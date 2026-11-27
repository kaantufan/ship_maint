/** Mirrors the server upload limits (routes/documents.ts DOCUMENT_MAX_FILE_SIZE / DOCUMENT_DECLARATIONS). */
export const DOCUMENT_MAX_BYTES = 10 * 1024 * 1024;
export const DOCUMENT_ACCEPT = '.pdf,.jpg,.jpeg,.png,.gif,.webp,.doc,.docx,.xls,.xlsx';

const DOCUMENT_EXTENSIONS = DOCUMENT_ACCEPT.split(',');

/** The reason the server would refuse this file, so the user hears it before the upload. */
export function documentFileProblem(file: File): 'tooLarge' | 'type' | null {
    if (file.size > DOCUMENT_MAX_BYTES) return 'tooLarge';
    const dot = file.name.lastIndexOf('.');
    const extension = dot < 0 ? '' : file.name.slice(dot).toLowerCase();
    return DOCUMENT_EXTENSIONS.includes(extension) ? null : 'type';
}
