import sharp from 'sharp';
import path from 'path';
import fs from 'fs/promises';
import { v4 as uuidv4 } from 'uuid';
import logger from '../config/logger';

const UPLOAD_DIR = process.env.UPLOAD_DIR || './uploads/photos';
const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10MB
const MAX_WIDTH = 1920; // Max width for resize
const JPEG_QUALITY = 80; // Compression quality

export interface ProcessedPhoto {
  fileName: string;
  filePath: string;
  originalSize: number;
  processedSize: number;
  width: number;
  height: number;
}

export class PhotoService {
  constructor() {
    this.ensureUploadDir();
  }

  private async ensureUploadDir() {
    try {
      await fs.mkdir(UPLOAD_DIR, { recursive: true });
    } catch (error) {
      logger.error('Failed to create upload directory', { error });
    }
  }

  async processImage(buffer: Buffer, originalName: string): Promise<ProcessedPhoto> {
    const originalSize = buffer.length;
    const ext = path.extname(originalName).toLowerCase();
    const fileName = `${uuidv4()}.jpg`; // Always convert to JPEG for consistency
    const filePath = path.join(UPLOAD_DIR, fileName);

    try {
      // Process with Sharp
      const processed = await sharp(buffer)
        .resize(MAX_WIDTH, null, { 
          withoutEnlargement: true,
          fit: 'inside'
        })
        .jpeg({ 
          quality: JPEG_QUALITY,
          progressive: true,
          mozjpeg: true // Better compression
        })
        .toBuffer();

      // Save processed file
      await fs.writeFile(filePath, processed);

      // Get dimensions
      const metadata = await sharp(processed).metadata();

      return {
        fileName,
        filePath: `/uploads/photos/${fileName}`,
        originalSize,
        processedSize: processed.length,
        width: metadata.width || 0,
        height: metadata.height || 0
      };
    } catch (error) {
      logger.error('Image processing failed', { error, originalName });
      throw new Error('Image processing failed');
    }
  }

  async deletePhoto(filePath: string): Promise<void> {
    try {
      const fullPath = path.join(process.cwd(), filePath);
      await fs.unlink(fullPath);
      logger.info('Photo deleted', { filePath });
    } catch (error) {
      logger.warn('Failed to delete photo (may not exist)', { filePath, error });
    }
  }

  getCompressionRatio(original: number, processed: number): string {
    const ratio = ((original - processed) / original * 100).toFixed(1);
    return `${ratio}%`;
  }
}

export const photoService = new PhotoService();
