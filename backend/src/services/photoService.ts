import sharp from 'sharp';
import { v4 as uuidv4 } from 'uuid';
import logger from '../config/logger';
import {
  assertTenantOwnedStorageKey,
  getStorageService,
  IStorageService,
} from './storageService';

const MAX_WIDTH = 1920; // Max width for resize
const JPEG_QUALITY = 80; // Compression quality
const PHOTO_CATEGORY = 'maintenance-photos';
export const MAX_STORED_PHOTO_BYTES = 10 * 1024 * 1024;

export interface ProcessedPhoto {
  fileName: string;
  filePath: string;
  originalSize: number;
  processedSize: number;
  width: number;
  height: number;
}

export interface PreparedPhoto extends Omit<ProcessedPhoto, 'filePath'> {
  buffer: Buffer;
  contentType: 'image/jpeg';
}

export class PhotoService {
  constructor(private readonly storage: IStorageService = getStorageService()) {}

  async prepareImage(buffer: Buffer, originalName: string): Promise<PreparedPhoto> {
    const originalSize = buffer.length;
    const fileName = `${uuidv4()}.jpg`; // Always convert to JPEG for consistency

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

      // Complete every fallible image transformation before the external
      // write, so a metadata failure cannot strand an unreferenced object.
      const metadata = await sharp(processed).metadata();

      return {
        fileName,
        buffer: processed,
        contentType: 'image/jpeg',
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

  async processImage(buffer: Buffer, originalName: string, tenantId: string): Promise<ProcessedPhoto> {
    try {
      const prepared = await this.prepareImage(buffer, originalName);
      const filePath = await this.storage.upload(
        tenantId,
        PHOTO_CATEGORY,
        prepared.fileName,
        prepared.buffer,
        prepared.contentType,
      );
      return {
        fileName: prepared.fileName,
        filePath,
        originalSize: prepared.originalSize,
        processedSize: prepared.processedSize,
        width: prepared.width,
        height: prepared.height,
      };
    } catch (error) {
      logger.error('Image processing failed', { error, originalName });
      throw new Error('Image processing failed');
    }
  }

  async deletePhoto(filePath: string, tenantId: string): Promise<void> {
    try {
      assertTenantOwnedStorageKey(tenantId, filePath, PHOTO_CATEGORY);
      await this.storage.delete(filePath);
      logger.info('Photo deleted');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        logger.info('Photo already absent from storage');
        return;
      }

      logger.warn('Failed to delete photo', { error });
      throw error;
    }
  }

  async readPhoto(filePath: string, tenantId: string): Promise<Buffer> {
    assertTenantOwnedStorageKey(tenantId, filePath, PHOTO_CATEGORY);
    return this.storage.read(filePath, MAX_STORED_PHOTO_BYTES);
  }

  getCompressionRatio(original: number, processed: number): string {
    const ratio = ((original - processed) / original * 100).toFixed(1);
    return `${ratio}%`;
  }
}

export const photoService = new PhotoService();
