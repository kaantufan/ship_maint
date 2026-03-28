# /add-photo-upload — Phase 2.3

**Agent:** neryth_fixer
**Phase:** 2 (Core Feature Changes)
**Estimated Time:** 3h

## Objective
All personnel should be able to upload a maximum of 5 photos when performing maintenance (instead of writing maintenance reports).

## Implementation

### Backend: Photo Upload Endpoint

#### Modify Maintenance Route
In `backend/src/routes/maintenance.ts`:

1. Add photo upload endpoint:
```
POST /maintenance/:id/photos — Upload photos (max 5 per record)
GET  /maintenance/:id/photos — List photos for a record
DELETE /maintenance/:id/photos/:photoId — Delete a photo
```

2. Use multer with configuration:
   - Max files: 5 per maintenance record
   - Allowed types: `image/jpeg`, `image/png`, `image/webp`
   - Max file size: 10MB per photo
   - Validate magic bytes (not just extension)
   - Generate UUID filenames

3. Check total photo count before upload:
   - If record already has 5 photos, reject with `MAX_PHOTOS_REACHED`
   - If upload would exceed 5, reject with count info

4. Store metadata in DB (existing Photo model or new):
   - maintenanceRecordId
   - filename (UUID-generated)
   - originalFilename
   - mimeType
   - size
   - uploadedBy (userId)
   - uploadedAt

### Frontend: PhotoUploader Component

Create `frontend/src/components/PhotoUploader.tsx`:

1. **Grid Layout:** 2x3 grid showing uploaded photos as thumbnails
2. **Upload Zone:** Click or drag-drop area (visible when < 5 photos)
3. **Camera Button:** Mobile-only button to capture from camera
4. **Counter:** "3/5 photos" indicator
5. **Delete:** X button on each photo thumbnail (with confirmation)
6. **Preview:** Click photo to view full-size in modal
7. **Upload Progress:** Show progress bar per file during upload
8. **Error Handling:** Show toast for invalid file type, size exceeded, etc.

### Integration Points

1. **Maintenance Creation Form:**
   - Add PhotoUploader below the form fields
   - Photos can be uploaded after the maintenance record is created
   - Show "Save record first, then add photos" if record not yet created

2. **Maintenance Detail View:**
   - Show photo gallery in the record detail
   - Allow adding more photos (up to 5 total)
   - Allow deleting photos (own photos or SYSTEM_ADMIN)

3. **Maintenance List:**
   - Show photo count badge on records that have photos

### Security (Coordinate with neryth_cybersec)
- File type validation by magic bytes
- UUID filenames (no user input in paths)
- Tenant-scoped storage paths: `uploads/{companyId}/maintenance/{recordId}/`
- Pre-signed URLs for serving (S3) or authenticated endpoints (local)
- `Content-Disposition: attachment` on downloads

## Validation
- Build passes
- Can upload 1-5 photos
- 6th photo rejected with clear message
- Photos display in grid
- Camera capture works on mobile
- Delete works with confirmation
- Both light/dark themes look correct
