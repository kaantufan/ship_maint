import { Prisma } from '@prisma/client';

// The method keeps anonymous browser reports that claim type SERVER_ERROR out of the server bucket.
export const SERVER_ERROR_WHERE: Prisma.ErrorTrackingLogWhereInput = { type: 'SERVER_ERROR', method: { not: null } };
