import { EVIDENCE_PHOTO_MAX_EDGE, evidencePhotoResize } from '@/evidence/native';

describe('evidence photo size', () => {
  it('scales only the long edge of a large photo down to the evidence size and never upscales', () => {
    expect(evidencePhotoResize(4032, 3024)).toEqual({ width: EVIDENCE_PHOTO_MAX_EDGE });
    expect(evidencePhotoResize(3024, 4032)).toEqual({ height: EVIDENCE_PHOTO_MAX_EDGE });
    expect(evidencePhotoResize(1600, 900)).toBeNull();
    expect(evidencePhotoResize(800, 600)).toBeNull();
    expect(evidencePhotoResize(0, 0)).toBeNull();
  });
});
