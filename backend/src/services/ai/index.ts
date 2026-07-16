/**
 * AI Services Index
 *
 * Centralized exports for all AI/RAG services.
 */

// AI Configuration
export {
    getAIConfig,
    isAIConfigured,
    getModelInfo,
    AIProvider,
    ChatbotType,
    AIConfig,
    CHATBOT_SYSTEM_PROMPTS,
} from '../../config/aiConfig';

// AI Provider Service
export {
    createChatModel,
    createEmbeddingModel,
    withRateLimit,
    withRateLimitAsyncIterable,
    getRateLimitStatus,
    checkProviderHealth,
    AIProviderError,
    supportsStreaming,
} from './aiProviderService';

// Document Loader
export {
    loadDocument,
    loadDocumentsBatch,
    streamDocumentContent,
    getDocumentMetadata,
    detectDocumentType,
    normalizeContent,
    isSupportedFileType,
    DocumentLoaderError,
    LoadedDocument,
    DocumentMetadata,
    DocumentType,
} from './documentLoader';

// Embedding Service
export {
    chunkDocument,
    chunkDocuments,
    embedChunks,
    generateEmbedding,
    generateEmbeddingsBatch,
    processDocuments,
    reembedChunks,
    getChunkingStats,
    EmbeddingError,
    DocumentChunk,
    EmbeddedChunk,
    ChunkingOptions,
    ProgressCallback,
} from './embeddingService';

// RAG Pipeline
export {
    ingestDocument,
    ingestTextContent,
    searchVectors,
    assembleContext,
    retrieveContext,
    clearDocumentEmbeddings,
    deleteDocumentEmbeddings,
    getDocumentEmbeddingStats,
    RAGPipelineError,
    ProcessedDocument,
    VectorSearchResult,
    RAGContext,
    IngestionOptions,
} from './ragPipeline';

// Chat Service
export {
    chat,
    streamChat,
    getConversations,
    getConversation,
    deleteConversation,
    clearConversations,
    checkChatHealth,
    ChatServiceError,
    ChatMessage,
    SourceCitation,
    ChatCompletionResult,
    StreamingChunk,
    ChatOptions,
    ConversationSummary,
} from './chatService';
