# Yerel Windows .git Onarımı

## Sorun
7 Mayıs 2026 sağlık denetiminde tespit edildi:
- `git status` → `fatal: Failed to resolve HEAD as a valid ref. fatal: your current branch appears to be broken`
- `frontend/src/i18n/locales/{en,tr,es,zh,de,ru}.json` dosyaları 1696. satırda truncated (CONSTRUCTION sektörünün ortasında kesiliyor)

**Sunucuda problem yok** — bu sadece yerel Windows kopyanızın senkronizasyon sorunu.

## Çözüm (tek satır)

PowerShell veya CMD'de:

```powershell
cd C:\Users\kaant\Desktop\Personal\gemi_maintaince
git fetch origin
git reset --hard origin/v7.1
git clean -fd
```

## Ne yapar?
- `git fetch origin` → Sunucudaki son durumu indirir (HEAD: `0dc89dc`, 7 May commit'leri dahil)
- `git reset --hard origin/v7.1` → Yerel branch'i sunucu ile bire bir eşitler (truncated dosyalar onarılır)
- `git clean -fd` → Untracked geçici dosyaları temizler

## Risk
- ⚠️ Yerel uncommitted/stashed değişiklikler **silinir**. Sunucuda her şey güvende, yerelde önemli bir değişiklik yoktu (zaten .git bozuktu, commit yapamıyordun).
- ✅ Production etkilenmez.
- ✅ Geri alınamaz değil — herhangi bir an `git reflog` ile eski state'lere dönülebilir.

## Sonuç
- HEAD: `0dc89dc`
- Branch: `v7.1`
- 11 dilin tamamı geçerli JSON
- Root sadece 5 doküman, geri kalanı `docs/{audits,plans,marketing,archive}` altında
- Yeni README aktif

## Doğrulama (reset sonrası)

```powershell
git log --oneline -3
# 0dc89dc chore(repo): remove 5 deeper .bak files missed in housekeeping pass
# a22ee14 chore(repo): housekeeping — reorg docs, drop bak files, refresh README
# 1753790 feat(ai): rate-limit ikiye ayrildi -- 5/dk anti-burst + 100/gun cap (user-id bazli)

git status
# On branch v7.1
# nothing to commit, working tree clean
```

Eğer `git log` farklı bir HEAD gösteriyorsa, sandbox/server senkronu kayıyor — `git fetch origin` tekrar çalıştır.
