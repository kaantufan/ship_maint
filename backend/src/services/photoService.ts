import sharp from 'sharp';
import path from 'path';
import fs from 'fs/promises';
import { v4 as uuidv4 } from 'uuid';
import logger from '../config/logger';

const UPLOAD_DIR = process.env.UPLOAD_DIR || './uploads/photos';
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
      // writeFile may reject after a partial filesystem write. The destination is
      // known up front, so always attempt compensation; ENOENT simply means there
      // was nothing to remove (for example, Sharp failed before writing).
      try {
        await fs.unlink(filePath);
      } catch (cleanupError) {
        if ((cleanupError as NodeJS.ErrnoException).code !== 'ENOENT') {
          logger.warn('Failed to clean up partially processed image', {
            fileName,
            error: cleanupError,
          });
        }
      }
      logger.error('Image processing failed', { error, originalName });
      throw new Error('Image processing failed');
    }
  }

  async deletePhoto(filePath: string): Promise<void> {
    try {
      // Only the generated basename is trusted; storage may live outside cwd
      // when UPLOAD_DIR is configured in production.
      const fullPath = path.resolve(UPLOAD_DIR, path.basename(filePath));
      await fs.unlink(fullPath);
      logger.info('Photo deleted', { filePath });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        logger.info('Photo already absent from storage', { filePath });
        return;
      }

      logger.warn('Failed to delete photo', { filePath, error });
      throw error;
    }
  }

  async getStoredPhotoPath(filePath: string): Promise<string> {
    const fullPath = path.resolve(UPLOAD_DIR, path.basename(filePath));
    await fs.access(fullPath);
    return fullPath;
  }

  getCompressionRatio(original: number, processed: number): string {
    const ratio = ((original - processed) / original * 100).toFixed(1);
    return `${ratio}%`;
  }
}

export const photoService = new PhotoService();
