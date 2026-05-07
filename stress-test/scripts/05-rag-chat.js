// K2 — RAG / AI Chat Stress
// 10 VU concurrent /api/ai/chat. Ollama bottleneck testi.
// JWT zorunlu — token yoksa skip.

import http from 'k6/http';
import { check, sleep } from 'k6';
import { Trend, Counter } from 'k6/metrics';
import { BASE_URL, HAS_TOKEN, commonHeaders, isRateLimited } from './lib/config.js';

const chatDuration = new Trend('chat_duration_ms');
const chatErrors = new Counter('chat_errors');
const chatRateLimited = new Counter('chat_rate_limited');

const QUESTIONS = [
  'Tesisimde hangi bakım türleri öncelikli?',
  'Onarım siparişleri nasıl oluşturulur?',
  'Çalışan personelimi nasıl listeleyebilirim?',
  'Yedek parça stokumu nasıl kontrol edebilirim?',
  'SLA ihlalleri için raporu nasıl çekerim?',
  'Filo araçlarım için bakım planı nasıl yaparım?',
  'Sertifika yenilemelerini nasıl takip ederim?',
  'Aylık bakım maliyetimi nereden görebilirim?',
  'Kullanıcı rolleri nasıl yönetilir?',
  'Bildirim ayarlarımı nasıl değiştirebilirim?',
];

const CHATBOT_TYPES = ['HELP', 'MANUAL', 'MAINTENANCE'];

export const options = {
  scenarios: {
    rag_concurrent: {
      executor: 'constant-vus',
      vus: parseInt(__ENV.RAG_VUS || '10'),
      duration: __ENV.RAG_DURATION || '3m',
      tags: { scenario: 'rag' },
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.10'],
    chat_duration_ms: ['p(95)<15000', 'p(99)<30000'],   // Ollama yavaş, gerçekçi olalım
    'http_req_duration{endpoint:rag-chat}': ['p(95)<15000'],
  },
};

export function setup() {
  if (!HAS_TOKEN) {
    console.error('[rag] NERYTH_TEST_TOKEN gerekli — bu test JWT olmadan çalışmaz. Skip.');
    return { skip: true };
  }
  return { skip: false };
}

export default function (data) {
  if (data.skip) {
    sleep(1);
    return;
  }

  const question = QUESTIONS[Math.floor(Math.random() * QUESTIONS.length)];
  const chatbotType = CHATBOT_TYPES[Math.floor(Math.random() * CHATBOT_TYPES.length)];

  const payload = JSON.stringify({
    message: question,
    chatbotType,
  });

  const start = Date.now();
  const res = http.post(`${BASE_URL}/api/ai/chat`, payload, {
    headers: commonHeaders(),
    timeout: '60s',
    tags: { endpoint: 'rag-chat', chatbot: chatbotType, stage: 'rag' },
  });
  const duration = Date.now() - start;

  chatDuration.add(duration);

  if (isRateLimited(res)) {
    chatRateLimited.add(1);
  }

  const ok = check(res, {
    'chat status 200': (r) => r.status === 200,
    'chat has answer': (r) => {
      try {
        const body = JSON.parse(r.body);
        return body.data.answer != null || body.data.content != null;
      } catch { return false; }
    },
    'chat <30s': (r) => r.timings.duration < 30000,
  });

  if (!ok) chatErrors.add(1);

  sleep(2);  // gerçek kullanıcı düşünme süresi
}

export function handleSummary(data) {
  return {
    'stress-test/reports/05-rag-chat.json': JSON.stringify(data, null, 2),
    stdout: `
=== RAG CHAT STRESS SUMMARY ===
Total chats: ${data.metrics.iterations.values.count}
Failed: ${(data.metrics.http_req_failed.values.rate * 100).toFixed(2)}%
Chat p50/p95/p99: ${data.metrics.chat_duration_ms.values['p(50)'].toFixed(0)}ms / ${data.metrics.chat_duration_ms.values['p(95)'].toFixed(0)}ms / ${data.metrics.chat_duration_ms.values['p(99)'].toFixed(0)}ms
Chat errors: ${data.metrics.chat_errors.values.count || 0}
Rate-limited: ${data.metrics.chat_rate_limited.values.count || 0}
================================
`,
  };
}
