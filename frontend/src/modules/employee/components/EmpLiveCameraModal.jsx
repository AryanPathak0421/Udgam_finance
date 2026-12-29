import { useEffect, useRef, useState } from 'react';
import { compressImage } from '../../../utils/image.js';
import Icon from '../../../components/Icon.jsx';

/**
 * Reusable In-App Live Camera Modal for the Employee App.
 * Uses getUserMedia so Android WebView / mobile browsers open the camera directly
 * without dropping page state, with an automatic native camera-capture fallback.
 */
export default function EmpLiveCameraModal({
  open,
  title = 'Capture Photo',
  defaultFacing = 'environment',
  maxSide = 1200,
  quality = 0.8,
  allowFileFallback = true,
  onCapture,
  onClose,
}) {
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const fallbackRef = useRef(null);
  const [facingMode, setFacingMode] = useState(defaultFacing);
  const [ready, setReady] = useState(false);
  const [err, setErr] = useState('');

  const stopStream = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setReady(false);
  };

  const startStream = async (mode) => {
    stopStream();
    setErr('');
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setErr('Live camera is not supported in this browser. Use "Device Camera" below.');
      return;
    }
    try {
      const s = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: mode, width: { ideal: 1280 }, height: { ideal: 960 } },
        audio: false,
      });
      streamRef.current = s;
      if (videoRef.current) {
        videoRef.current.srcObject = s;
        await videoRef.current.play().catch(() => {});
      }
      setReady(true);
    } catch {
      setErr('Camera permission blocked or unavailable. Use "Device Camera" below.');
    }
  };

  useEffect(() => {
    if (!open) {
      stopStream();
      setErr('');
      return undefined;
    }
    setFacingMode(defaultFacing);
    startStream(defaultFacing);
    return () => stopStream();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, defaultFacing]);

  const handleCapture = () => {
    const video = videoRef.current;
    if (!video || !video.videoWidth) return;
    const scale = Math.min(1, maxSide / Math.max(video.videoWidth, video.videoHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', quality);
    stopStream();
    onCapture?.(dataUrl);
    onClose?.();
  };

  const handleSwitch = () => {
    const next = facingMode === 'environment' ? 'user' : 'environment';
    setFacingMode(next);
    startStream(next);
  };

  const handleFallbackFile = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const b64 = await compressImage(file, { maxSide, quality });
      stopStream();
      onCapture?.(b64, file.name);
      onClose?.();
    } catch (ex) {
      setErr(ex.message || 'Could not process captured photo');
    }
  };

  if (!open) return null;

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 10050,
        background: 'rgba(0, 0, 0, 0.92)',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
      }}
    >
      <div style={{ width: '100%', maxWidth: 440, display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', color: '#fff' }}>
          <span style={{ fontWeight: 700, fontSize: '0.95rem', display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <Icon name="camera" size={18} />
            <span>{title}</span>
          </span>
          <button
            type="button"
            onClick={() => { stopStream(); onClose?.(); }}
            style={{ background: 'transparent', border: 'none', color: '#fff', fontSize: '1.25rem', cursor: 'pointer', display: 'inline-flex', alignItems: 'center' }}
          >
            <Icon name="cross" size={18} />
          </button>
        </div>

        <input
          ref={fallbackRef}
          type="file"
          accept="image/*"
          capture={facingMode === 'user' ? 'user' : 'environment'}
          onChange={handleFallbackFile}
          style={{ display: 'none' }}
        />

        {err ? (
          <div style={{ background: '#1e293b', color: '#fde68a', padding: 16, borderRadius: 12, textAlign: 'center', fontSize: '0.85rem' }}>
            <div style={{ marginBottom: 12 }}>{err}</div>
            {allowFileFallback && (
              <button
                type="button"
                className="emp-btn-primary"
                onClick={() => fallbackRef.current?.click()}
                style={{ padding: '10px 18px', fontWeight: 700, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}
              >
                <Icon name="camera" size={17} />
                <span>Open Device Camera</span>
              </button>
            )}
          </div>
        ) : (
          <div style={{ position: 'relative', width: '100%', borderRadius: 12, overflow: 'hidden', background: '#000', aspectRatio: '4/3' }}>
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted
              style={{ width: '100%', height: '100%', objectFit: 'cover' }}
            />
          </div>
        )}

        <div style={{ display: 'flex', gap: 10, justifyContent: 'center', flexWrap: 'wrap' }}>
          {!err && (
            <>
              <button
                type="button"
                className="emp-btn-primary"
                style={{ padding: '12px 24px', fontSize: '1rem', fontWeight: 800, flex: 1, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}
                disabled={!ready}
                onClick={handleCapture}
              >
                <Icon name="camera" size={18} />
                <span>Capture Photo</span>
              </button>
              <button
                type="button"
                className="emp-btn-secondary"
                style={{ padding: '12px 14px', fontSize: '0.9rem', color: '#fff', borderColor: '#475569', background: '#1e293b', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}
                onClick={handleSwitch}
                title="Switch Camera (Front/Back)"
              >
                <Icon name="refresh" size={16} />
                <span>Switch</span>
              </button>
            </>
          )}
          {allowFileFallback && !err && (
            <button
              type="button"
              className="emp-btn-secondary"
              style={{ padding: '12px 14px', fontSize: '0.82rem', color: '#cbd5e1', borderColor: '#475569', background: '#1e293b', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}
              onClick={() => fallbackRef.current?.click()}
            >
              <Icon name="camera" size={15} />
              <span>System Camera</span>
            </button>
          )}
          <button
            type="button"
            className="emp-btn-secondary"
            style={{ padding: '12px 16px', fontSize: '0.9rem', color: '#f87171', borderColor: '#ef4444', background: '#1e293b' }}
            onClick={() => { stopStream(); onClose?.(); }}
          >
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}
