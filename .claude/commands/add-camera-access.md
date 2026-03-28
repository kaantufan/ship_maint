# /add-camera-access — Phase 2.5

**Agent:** neryth_fixer
**Phase:** 2 (Core Feature Changes)
**Estimated Time:** 1.5h

## Objective
Enable camera access for photo capture on mobile web browsers. Since this is a web-based system (not Electron), we need to use the MediaDevices API.

## Implementation

### Check Existing Camera Component
Read `frontend/src/components/ImageCapture.tsx` — it may already exist. If so, enhance it. If not, create it.

### Create/Enhance CameraCapture Component
File: `frontend/src/components/CameraCapture.tsx`

```typescript
// Core functionality:
// 1. Request camera permission via navigator.mediaDevices.getUserMedia
// 2. Show live camera preview in a modal
// 3. Capture photo on button press
// 4. Allow retake
// 5. Return captured image as File/Blob

interface CameraCaptureProps {
  onCapture: (file: File) => void;
  onClose: () => void;
  maxSizeMB?: number; // default 10
}
```

### Features
1. **Permission Request:**
   - On first use, browser shows camera permission dialog
   - If denied, show friendly message: "Camera access is needed to take photos. Please allow camera access in your browser settings."
   - Detect if device has camera (`navigator.mediaDevices.enumerateDevices()`)

2. **Camera Preview:**
   - Full-screen modal on mobile
   - Prefer rear camera on mobile (`facingMode: 'environment'`)
   - Switch camera button (front/back) if multiple cameras

3. **Capture:**
   - Large circular capture button
   - Flash animation on capture
   - Preview captured image with Retake/Use buttons

4. **Processing:**
   - Compress image if needed (canvas resize)
   - Convert to JPEG with quality 0.8
   - Generate filename: `photo-{timestamp}.jpg`

5. **PWA Considerations:**
   - Camera works in PWA standalone mode
   - Falls back to `<input type="file" accept="image/*" capture="environment">` if MediaDevices API unavailable

### Update Permissions Policy
In Caddy config or HTML meta, ensure camera is allowed:
```html
<meta http-equiv="Permissions-Policy" content="camera=(self)">
```

Also update Helmet config in backend if it sets Permissions-Policy header:
```typescript
helmet({
  permissionsPolicy: {
    features: {
      camera: ["'self'"],  // Allow camera for our own origin
    }
  }
})
```

### Integration
1. Add camera capture button to `PhotoUploader.tsx`
2. On mobile: show camera button prominently
3. On desktop: show file upload button (camera button hidden or secondary)
4. Detect mobile via `navigator.userAgent` or screen width

## Validation
- Build passes
- Camera permission requested on first use
- Live preview shows
- Photo capture works
- Falls back to file input on unsupported browsers
- Works in PWA mode
