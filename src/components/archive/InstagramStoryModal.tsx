import React, { useState, useRef, useEffect, useCallback } from 'react';
import {
  X,
  Download,
  Share2,
  Copy,
  Check,
  RectangleVertical,
  Send,
  Sparkles,
  Smartphone,
  Layers,
  FileText,
  Upload,
  RefreshCw,
  Link,
  Sliders,
  Palette,
  PenLine,
  Instagram
} from 'lucide-react';
import confetti from 'canvas-confetti';
import { Archive, MediaItem } from '../../types';
import { THEMES } from '../../config/themes';
import { PLATFORM_CONFIG } from '../../config/platform';
import { recordArchiveShare } from '../../lib/share';
import { copyTextToClipboard } from '../../lib/clipboard';

interface InstagramStoryModalProps {
  isOpen: boolean;
  onClose: () => void;
  archive: Archive;
  media?: MediaItem[];
  defaultMode?: 'story' | 'post';
}

export const InstagramStoryModal: React.FC<InstagramStoryModalProps> = ({
  isOpen,
  onClose,
  archive,
  media = [],
  defaultMode = 'story'
}) => {
  const [mode, setMode] = useState<'story' | 'post'>(defaultMode);
  const [copiedCaption, setCopiedCaption] = useState(false);
  const captionBoxRef = useRef<HTMLTextAreaElement | null>(null);
  const [copiedHandle, setCopiedHandle] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [isGenerating, setIsGenerating] = useState(false);
  const [isRenderingCanvas, setIsRenderingCanvas] = useState(false);
  const [selectedPhotoIndex, setSelectedPhotoIndex] = useState<number>(0);
  const [storyStyle, setStoryStyle] = useState<'midnight' | 'vintage' | 'aurora'>('midnight');
  // Three genuinely different card designs, not colour variants. 'classic' is
  // today's card and stays the default until one of these is chosen.
  const [cardLayout, setCardLayout] = useState<'classic' | 'bleed' | 'editorial' | 'gallery'>('bleed');
  const [customPhotoUrl, setCustomPhotoUrl] = useState<string | null>(null);
  // The caption printed on the card and the caption you paste into Instagram are
  // both the creator's words, so both start from a sensible default and stay
  // editable.
  const [cardCaption, setCardCaption] = useState<string>(archive.subtitle || 'Every laughter, inside joke, and memory etched in stone.');
  const [captionDraft, setCaptionDraft] = useState<string | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const theme = THEMES[archive.themeId] || THEMES['midnight-cinema'];

  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const shareUrl = archive.slug
    ? `${origin}/s/${archive.slug}`
    : (typeof window !== 'undefined' ? window.location.href : '');

  // Extract clean batch year
  const batchYearText = archive.batchLabel || `${archive.startYear}–${archive.endYear}`;

  // Curated photo collection from archive media + beautiful fallbacks
  const availablePhotos = [
    customPhotoUrl,
    ...(media.map((m) => (m.type === 'video' ? m.thumbnailUrl : m.url)).filter(Boolean)),
    'https://images.unsplash.com/photo-1523240795612-9a054b0db644?auto=format&fit=crop&w=1200&q=80',
    'https://images.unsplash.com/photo-1529156069898-49953e39b3ac?auto=format&fit=crop&w=1200&q=80',
    'https://images.unsplash.com/photo-1511632765486-a01980e01a18?auto=format&fit=crop&w=1200&q=80',
    'https://images.unsplash.com/photo-1580582932707-520aed937b7b?auto=format&fit=crop&w=1200&q=80'
  ].filter(Boolean) as string[];

  // Deduplicate URLs
  const uniquePhotos = Array.from(new Set(availablePhotos));
  const currentPhotoUrl = uniquePhotos[selectedPhotoIndex] || uniquePhotos[0];

  const defaultCaption = `✨ ${archive.title} (${batchYearText})\n\n"${cardCaption}"\n\n🔗 Open the full archive — timeline, photos and the memory wall:\n${shareUrl}\n\n#ClassOf${archive.endYear} #Yearbook #BatchOf${archive.endYear} #SchoolMemories #Farewell`;
  const instagramCaption = captionDraft ?? defaultCaption;


  // The caption is the thing people copy, so show all of it rather than clipping a line.
  useEffect(() => {
    const el = captionBoxRef.current;
    if (!el) return;
    const fit = () => {
      el.style.height = 'auto';
      el.style.height = `${el.scrollHeight + 2}px`;
    };
    fit();
    const raf = requestAnimationFrame(fit);
    return () => cancelAnimationFrame(raf);
  }, [instagramCaption, mode, isOpen]);

  // Draw card onto canvas with bulletproof layout & typography
  const renderCardCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    setIsRenderingCanvas(true);

    const isStory = mode === 'story';
    const width = 1080;
    const height = isStory ? 1920 : 1080;

    canvas.width = width;
    canvas.height = height;

    // Helper: Draw rounded rectangle
    const drawRoundedRect = (x: number, y: number, w: number, h: number, r: number) => {
      ctx.beginPath();
      ctx.moveTo(x + r, y);
      ctx.lineTo(x + w - r, y);
      ctx.quadraticCurveTo(x + w, y, x + w, y + r);
      ctx.lineTo(x + w, y + h - r);
      ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
      ctx.lineTo(x + r, y + h);
      ctx.quadraticCurveTo(x, y + h, x, y + h - r);
      ctx.lineTo(x, y + r);
      ctx.quadraticCurveTo(x, y, x + r, y);
      ctx.closePath();
    };

    // Helper: Draw card text with auto wrapping
    const drawWrappedText = (
      text: string,
      x: number,
      y: number,
      maxWidth: number,
      lineHeight: number,
      maxLines = 4
    ) => {
      const words = text.split(' ');
      let line = '';
      let curY = y;
      let lineCount = 0;

      for (let n = 0; n < words.length; n++) {
        const testLine = line + words[n] + ' ';
        const metrics = ctx.measureText(testLine);
        if (metrics.width > maxWidth && n > 0) {
          if (lineCount >= maxLines - 1) {
            ctx.fillText(line.trim() + '...', x, curY);
            return curY;
          }
          ctx.fillText(line.trim(), x, curY);
          line = words[n] + ' ';
          curY += lineHeight;
          lineCount++;
        } else {
          line = testLine;
        }
      }
      ctx.fillText(line.trim(), x, curY);
      return curY;
    };

    // ---- Alternative card designs -------------------------------------------
    // All three are 1080x1920, follow the archive theme, keep every word inside
    // the safe area (nothing above 250px or below 1600px), and carry no button.
    const drawLayoutCard = (layout: 'bleed' | 'editorial' | 'gallery') => {
      const canvas = canvasRef.current;
      const context = canvas?.getContext('2d');
      if (!canvas || !context) return;
      const w = 1080;
      const h = 1920;
      canvas.width = w;
      canvas.height = h;
      const vintage = storyStyle === 'vintage';
      const ink = vintage ? '#1c1917' : '#ffffff';
      const quietInk = vintage ? 'rgba(68, 64, 60, 0.72)' : 'rgba(226, 232, 240, 0.62)';
      const accentInk = vintage ? '#b45309' : '#f5b13d';
      const caption = (cardCaption.trim() || 'Every laughter, inside joke, and memory etched in stone.');
      const address = (shareUrl || '').replace(/^https?:\/\//, '');
      const margin = 96;

      if (vintage) {
        context.fillStyle = '#f8f4eb';
        context.fillRect(0, 0, w, h);
      } else {
        const bg = context.createLinearGradient(0, 0, 0, h);
        bg.addColorStop(0, '#0a0c14');
        bg.addColorStop(0.55, '#141824');
        bg.addColorStop(1, '#080a10');
        context.fillStyle = bg;
        context.fillRect(0, 0, w, h);
      }

      const wrapLines = (text: string, maxWidth: number, maxLines: number, font: string) => {
        context.font = font;
        const words = text.split(/\s+/).filter(Boolean);
        const lines: string[] = [];
        let line = '';
        for (const word of words) {
          const test = line ? `${line} ${word}` : word;
          if (context.measureText(test).width > maxWidth && line) {
            lines.push(line);
            line = word;
            if (lines.length === maxLines) break;
          } else {
            line = test;
          }
        }
        if (lines.length < maxLines && line) lines.push(line);
        return lines.slice(0, maxLines);
      };
      const drawLines = (lines: string[], x: number, startY: number, lineHeight: number) => {
        lines.forEach((line, index) => context.fillText(line, x, startY + index * lineHeight));
      };
      const orgLine = `${archive.organizationName.toUpperCase()} · ${batchYearText}`;
      const finish = () => setIsRenderingCanvas(false);

      const photo = new Image();
      photo.crossOrigin = 'anonymous';
      photo.onerror = () => {
        context.fillStyle = vintage ? '#e7dfd0' : '#1b1f2b';
        context.fillRect(margin, 420, w - margin * 2, 700);
        finish();
      };
      photo.onload = () => {
        if (layout === 'bleed') {
          // The photo runs edge to edge across the top of the card and the words
          // live on the dark panel below it, so no word can ever land on a face,
          // whatever the picture.
          const photoBand = Math.round(h * 0.62);
          const scale = Math.max(w / photo.width, photoBand / photo.height);
          const dw = photo.width * scale;
          const dh = photo.height * scale;
          context.drawImage(photo, (w - dw) / 2, 0, dw, dh);
          // fade the bottom of the photo into the panel so the join is soft
          const fade = context.createLinearGradient(0, photoBand - 240, 0, photoBand);
          fade.addColorStop(0, 'rgba(8, 10, 16, 0)');
          fade.addColorStop(1, 'rgba(8, 10, 16, 1)');
          context.fillStyle = fade;
          context.fillRect(0, photoBand - 240, w, 240);
          if (!vintage) {
            const panel = context.createLinearGradient(0, photoBand, 0, h);
            panel.addColorStop(0, '#0b0d15');
            panel.addColorStop(1, '#070910');
            context.fillStyle = panel;
            context.fillRect(0, photoBand, w, h - photoBand);
          }
          context.textAlign = 'center';
          context.font = 'bold 24px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
          context.fillStyle = vintage ? 'rgba(68, 64, 60, 0.9)' : 'rgba(255, 255, 255, 0.82)';
          {
            const eyebrowW = context.measureText(orgLine).width;
            const scrimW = eyebrowW + 140;
            const scrimX = w / 2 - scrimW / 2;
            const scrimTop = 270;
            const scrimH = 62;
            const strips = 26;
            const scrimBase = vintage ? '250, 246, 240' : '6, 8, 14';
            for (let strip = 0; strip < strips; strip += 1) {
              const t = strip / (strips - 1);
              const alpha = 0.42 * Math.sin(Math.PI * t);
              const scrim = context.createLinearGradient(scrimX, 0, scrimX + scrimW, 0);
              scrim.addColorStop(0, `rgba(${scrimBase}, 0)`);
              scrim.addColorStop(0.22, `rgba(${scrimBase}, ${alpha})`);
              scrim.addColorStop(0.78, `rgba(${scrimBase}, ${alpha})`);
              scrim.addColorStop(1, `rgba(${scrimBase}, 0)`);
              context.fillStyle = scrim;
              context.fillRect(scrimX, scrimTop + (scrimH / strips) * strip, scrimW, scrimH / strips + 1);
            }
            context.fillStyle = vintage ? 'rgba(68, 64, 60, 0.9)' : 'rgba(255, 255, 255, 0.9)';
          }
          context.fillText(orgLine, w / 2, 300);
          context.font = 'bold 68px Georgia, "Times New Roman", serif';
          context.fillStyle = ink;
          drawLines(wrapLines(archive.title, w - margin * 2, 2, 'bold 68px Georgia, "Times New Roman", serif'), w / 2, photoBand + 130, 78);
          context.font = 'italic 34px Georgia, "Times New Roman", serif';
          context.fillStyle = vintage ? 'rgba(68, 64, 60, 0.85)' : 'rgba(226, 232, 240, 0.85)';
          drawLines(wrapLines(`"${caption}"`, w - margin * 2 - 60, 2, 'italic 34px Georgia, "Times New Roman", serif'), w / 2, photoBand + 260, 44);
          if (address) {
            context.font = '500 22px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
            context.fillStyle = vintage ? 'rgba(68, 64, 60, 0.6)' : 'rgba(226, 232, 240, 0.5)';
            context.fillText(address, w / 2, photoBand + 350);
          }
          finish();
          return;
        }

        if (layout === 'editorial') {
          context.textAlign = 'left';
          context.font = 'bold 24px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
          context.fillStyle = accentInk;
          context.fillText(orgLine, margin, 300);
          context.strokeStyle = vintage ? 'rgba(28, 25, 23, 0.18)' : 'rgba(255, 255, 255, 0.18)';
          context.lineWidth = 2;
          context.beginPath();
          context.moveTo(margin, 330);
          context.lineTo(w - margin, 330);
          context.stroke();
          const frameW = w - margin * 2;
          const frameH = Math.round(frameW * 0.72);
          const frameY = 380;
          const scale = Math.max(frameW / photo.width, frameH / photo.height);
          const dw = photo.width * scale;
          const dh = photo.height * scale;
          context.save();
          context.beginPath();
          context.rect(margin, frameY, frameW, frameH);
          context.clip();
          context.drawImage(photo, margin + (frameW - dw) / 2, frameY + (frameH - dh) / 2, dw, dh);
          context.restore();
          context.font = 'bold 92px Georgia, "Times New Roman", serif';
          context.fillStyle = ink;
          const titleLines = wrapLines(archive.title, frameW, 2, 'bold 92px Georgia, "Times New Roman", serif');
          drawLines(titleLines, margin, frameY + frameH + 140, 104);
          const afterTitle = frameY + frameH + 140 + (titleLines.length - 1) * 104;
          context.font = 'italic 36px Georgia, "Times New Roman", serif';
          context.fillStyle = quietInk;
          drawLines(wrapLines(`"${caption}"`, frameW - 40, 3, 'italic 36px Georgia, "Times New Roman", serif'), margin, afterTitle + 70, 48);
          if (address) {
            context.font = '500 22px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
            context.fillStyle = quietInk;
            context.fillText(address, margin, 1560);
          }
          finish();
          return;
        }

        // gallery: quiet, small photo, lots of air
        context.textAlign = 'center';
        context.font = 'bold 22px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
        context.fillStyle = accentInk;
        context.fillText(orgLine, w / 2, 320);
        const gw = 700;
        const gh = Math.round(gw * (photo.height / photo.width));
        const gx = (w - gw) / 2;
        const gy = 400;
        const scale = Math.max(gw / photo.width, gh / photo.height);
        const dw = photo.width * scale;
        const dh = photo.height * scale;
        context.save();
        context.beginPath();
        context.rect(gx, gy, gw, Math.min(gh, 820));
        context.clip();
        context.drawImage(photo, gx + (gw - dw) / 2, gy + (Math.min(gh, 820) - dh) / 2, dw, dh);
        context.restore();
        const photoBottom = gy + Math.min(gh, 820);
        context.font = 'bold 56px Georgia, "Times New Roman", serif';
        context.fillStyle = ink;
        drawLines(wrapLines(archive.title, w - margin * 2, 2, 'bold 56px Georgia, "Times New Roman", serif'), w / 2, Math.min(photoBottom + 130, 1330), 66);
        context.font = 'italic 32px Georgia, "Times New Roman", serif';
        context.fillStyle = quietInk;
        drawLines(wrapLines(`"${caption}"`, w - margin * 2 - 120, 2, 'italic 32px Georgia, "Times New Roman", serif'), w / 2, Math.min(photoBottom + 270, 1440), 44);
        if (address) {
          context.font = '500 22px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
          context.fillStyle = quietInk;
          context.fillText(address, w / 2, Math.min(photoBottom + 400, 1540));
        }
        finish();
      };
      photo.src = currentPhotoUrl;
    };

    if (cardLayout !== 'classic') {
      drawLayoutCard(cardLayout);
      return;
    }

    // 1. Draw Canvas Background
    if (storyStyle === 'vintage') {
      ctx.fillStyle = '#f8f4eb';
      ctx.fillRect(0, 0, width, height);

      // Vintage outer frame
      ctx.strokeStyle = '#e2dac6';
      ctx.lineWidth = 14;
      ctx.strokeRect(36, 36, width - 72, height - 72);

      // Subtle warm vignette
      const radGrad = ctx.createRadialGradient(width / 2, height / 2, width * 0.2, width / 2, height / 2, width * 0.8);
      radGrad.addColorStop(0, 'rgba(255, 255, 255, 0.4)');
      radGrad.addColorStop(1, 'rgba(214, 199, 172, 0.35)');
      ctx.fillStyle = radGrad;
      ctx.fillRect(0, 0, width, height);
    } else if (storyStyle === 'aurora') {
      // Aurora Electric Gradient
      const grad = ctx.createLinearGradient(0, 0, width, height);
      grad.addColorStop(0, '#090d16');
      grad.addColorStop(0.35, '#1e1035');
      grad.addColorStop(0.7, '#2b1055');
      grad.addColorStop(1, '#0c1b33');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, width, height);

      // Neon orbs
      ctx.fillStyle = 'rgba(236, 72, 153, 0.18)';
      ctx.beginPath();
      ctx.arc(width * 0.2, height * 0.25, 380, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = 'rgba(245, 158, 11, 0.16)';
      ctx.beginPath();
      ctx.arc(width * 0.85, height * 0.65, 420, 0, Math.PI * 2);
      ctx.fill();
    } else {
      // Midnight Cinema Luxury
      const grad = ctx.createLinearGradient(0, 0, 0, height);
      grad.addColorStop(0, '#0a0c14');
      grad.addColorStop(0.5, '#141824');
      grad.addColorStop(1, '#080a10');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, width, height);

      // Warm Golden Ambient Glow
      const glowGrad = ctx.createRadialGradient(width / 2, isStory ? height * 0.4 : height * 0.45, 80, width / 2, isStory ? height * 0.4 : height * 0.45, 550);
      glowGrad.addColorStop(0, 'rgba(245, 158, 11, 0.12)');
      glowGrad.addColorStop(0.7, 'rgba(245, 158, 11, 0.02)');
      glowGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = glowGrad;
      ctx.fillRect(0, 0, width, height);
    }

    // Color definitions based on style
    const isVintage = storyStyle === 'vintage';
    const mainTextColor = isVintage ? '#1c1917' : '#ffffff';
    const subTextColor = isVintage ? '#78716c' : '#fbbf24';
    const quoteColor = isVintage ? '#44403c' : '#cbd5e1';

    // 2. Header / Organization Badge
    ctx.textAlign = 'center';
    const orgPillY = isStory ? 140 : 70;
    const orgPillHeight = 56;
    const orgPillWidth = Math.min(680, width - 200);

    // Pill background
    ctx.fillStyle = isVintage ? 'rgba(0, 0, 0, 0.06)' : 'rgba(245, 158, 11, 0.14)';
    drawRoundedRect(width / 2 - orgPillWidth / 2, orgPillY, orgPillWidth, orgPillHeight, orgPillHeight / 2);
    ctx.fill();

    if (!isVintage) {
      ctx.strokeStyle = 'rgba(245, 158, 11, 0.35)';
      ctx.lineWidth = 2;
      drawRoundedRect(width / 2 - orgPillWidth / 2, orgPillY, orgPillWidth, orgPillHeight, orgPillHeight / 2);
      ctx.stroke();
    }

    ctx.font = 'bold 24px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
    ctx.fillStyle = subTextColor;
    ctx.fillText(`${archive.organizationName.toUpperCase()} · ${batchYearText}`, width / 2, orgPillY + 36);

    // 3. Title Heading
    ctx.font = 'bold 62px "Playfair Display", Georgia, serif';
    ctx.fillStyle = mainTextColor;
    const titleStartY = isStory ? 262 : 168;
    const titleEndY = drawWrappedText(archive.title, width / 2, titleStartY, 900, 74, 2);

    // 4. Photo Dimensions & Geometry
    const photoWidth = isStory ? 880 : 880;
    const photoHeight = isStory ? 940 : 540;
    const photoX = (width - photoWidth) / 2;
    const photoY = isStory ? (titleEndY + 50) : 260;

    // Helper to finish drawing text after image loads
    const drawFooterContent = () => {
      // Subtitle / Quote
      const quoteStartY = isStory ? (photoY + photoHeight + 78) : 830;
      // A synthesised italic double-draws the glyphs and smears letters like w
      // into each other, so the caption asks for a face that has a real italic.
      ctx.font = 'italic 32px Georgia, "Times New Roman", serif';
      ctx.fillStyle = quoteColor;
      const quote = `"${cardCaption.trim() || 'Every laughter, inside joke, and memory etched in stone.'}"`;
      const quoteEndY = drawWrappedText(quote, width / 2, quoteStartY, 800, 46, 3);

      // The archive's own address, small and quiet, so anyone who screenshots
      // the story still knows where it lives. No creator handle, no branding.
      if (isStory) {
        ctx.font = '500 24px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
        ctx.fillStyle = isVintage ? 'rgba(87, 83, 78, 0.75)' : 'rgba(226, 232, 240, 0.55)';
        const address = (shareUrl || '').replace(/^https?:\/\//, '');
        if (address) ctx.fillText(address, width / 2, quoteEndY + 56);
      }

      setIsRenderingCanvas(false);
    };

    // 5. Load and Draw Image
    const img = new Image();
    img.crossOrigin = 'anonymous';

    img.onload = () => {
      // Photo Shadow
      ctx.shadowColor = isVintage ? 'rgba(0, 0, 0, 0.25)' : 'rgba(0, 0, 0, 0.6)';
      ctx.shadowBlur = isVintage ? 24 : 40;
      ctx.shadowOffsetY = 16;

      if (isVintage) {
        // Polaroid Frame
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(photoX - 18, photoY - 18, photoWidth + 36, photoHeight + 64);
        ctx.strokeStyle = '#e5e0d3';
        ctx.lineWidth = 2;
        ctx.strokeRect(photoX - 18, photoY - 18, photoWidth + 36, photoHeight + 64);
      }

      ctx.save();
      // Clip rounded corners for modern styles
      if (!isVintage) {
        drawRoundedRect(photoX, photoY, photoWidth, photoHeight, 36);
        ctx.clip();
      }

      // Draw photo with object-fit: cover
      const scale = Math.max(photoWidth / img.width, photoHeight / img.height);
      const scaledW = img.width * scale;
      const scaledH = img.height * scale;
      const offsetX = photoX + (photoWidth - scaledW) / 2;
      const offsetY = photoY + (photoHeight - scaledH) / 2;

      ctx.drawImage(img, offsetX, offsetY, scaledW, scaledH);
      ctx.restore();

      // Reset shadows
      ctx.shadowColor = 'transparent';
      ctx.shadowBlur = 0;
      ctx.shadowOffsetY = 0;

      // Draw subtle border around photo in modern modes
      if (!isVintage) {
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)';
        ctx.lineWidth = 2;
        drawRoundedRect(photoX, photoY, photoWidth, photoHeight, 36);
        ctx.stroke();
      }

      drawFooterContent();
    };

    img.onerror = () => {
      // Fallback placeholder block if image CORS fails
      ctx.fillStyle = isVintage ? '#e5e0d3' : '#1e293b';
      drawRoundedRect(photoX, photoY, photoWidth, photoHeight, 24);
      ctx.fill();

      ctx.font = 'bold 36px sans-serif';
      ctx.fillStyle = isVintage ? '#78716c' : '#94a3b8';
      ctx.fillText('🎓 Batch Memory Vault', width / 2, photoY + photoHeight / 2);

      drawFooterContent();
    };

    img.src = currentPhotoUrl;
  }, [mode, storyStyle, currentPhotoUrl, archive, batchYearText, cardCaption, cardLayout]);

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    // Draw only once the fonts are settled: drawing mid-swap lays one font's
    // glyphs over another's and the caption looks smeared.
    const run = () => {
      if (cancelled) return;
      renderCardCanvas();
    };
    const timer = setTimeout(() => {
      const fonts = (document as Document & { fonts?: FontFaceSet }).fonts;
      if (fonts?.ready) fonts.ready.then(run).catch(run);
      else run();
    }, 50);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [isOpen, renderCardCanvas]);

  if (!isOpen) return null;

  // Download High-Res Image
  const handleDownloadCard = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    setIsGenerating(true);
    try {
      const link = document.createElement('a');
      link.download = `${archive.slug || 'archive'}-instagram-${mode}.png`;
      link.href = canvas.toDataURL('image/png');
      link.click();
      recordArchiveShare(archive.id, mode === 'story' ? 'instagram_story' : 'instagram_post', 'downloaded');

      confetti({
        particleCount: 50,
        spread: 70,
        origin: { y: 0.6 }
      });
    } catch (err) {
      console.error('Canvas export error:', err);
    } finally {
      setIsGenerating(false);
    }
  };

  // Direct Web Share with File Payload (Supported on Mobile/Instagram)
  const handleDirectWebShare = async () => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    setIsGenerating(true);
    try {
      canvas.toBlob(async (blob) => {
        if (!blob) {
          handleDownloadCard();
          return;
        }
        const file = new File([blob], `${archive.slug || 'archive'}-${mode}.png`, {
          type: 'image/png'
        });

        if (navigator.canShare && navigator.canShare({ files: [file] })) {
          await navigator.share({
            files: [file],
            title: archive.title,
            text: instagramCaption
          });
          recordArchiveShare(archive.id, mode === 'story' ? 'instagram_story' : 'instagram_post', 'shared');
        } else {
          // Fallback to regular download + copy
          handleDownloadCard();
          handleCopyCaption();
        }
        setIsGenerating(false);
      }, 'image/png');
    } catch (err) {
      setIsGenerating(false);
      handleDownloadCard();
    }
  };

  // Copy Instagram Caption
  const handleCopyCaption = async () => {
    try {
      await copyTextToClipboard(instagramCaption);
      recordArchiveShare(archive.id, mode === 'story' ? 'instagram_story' : 'instagram_post', 'copied');
      setCopiedCaption(true);
      confetti({ particleCount: 30, spread: 50, origin: { y: 0.8 } });
      setTimeout(() => setCopiedCaption(false), 2500);
    } catch (err) {
      console.error(err);
    }
  };

  const handleCopyHandle = async () => {
    try {
      await copyTextToClipboard(PLATFORM_CONFIG.author.displayHandle);
      setCopiedHandle(true);
      setTimeout(() => setCopiedHandle(false), 2200);
    } catch (err) {
      console.error(err);
    }
  };

  // Copy Archive Link
  const handleCopyLink = async () => {
    try {
      await copyTextToClipboard(shareUrl);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2500);
    } catch (err) {
      console.error(err);
    }
  };

  // Custom photo upload from user device
  const handlePhotoUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setCustomPhotoUrl(reader.result);
        setSelectedPhotoIndex(0);
      }
    };
    reader.readAsDataURL(file);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 md:p-6 bg-black/85 backdrop-blur-md animate-in fade-in duration-200 overflow-y-auto">
      <div
        className="relative w-full max-w-4xl max-h-[92vh] rounded-3xl bg-neutral-900 border border-white/15 text-neutral-100 shadow-2xl overflow-hidden flex flex-col my-auto"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 sm:px-6 sm:py-5 border-b border-white/10 flex items-center justify-between bg-gradient-to-r from-amber-500/15 via-amber-500/5 to-transparent flex-shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-2xl bg-amber-400 flex items-center justify-center text-neutral-950 shadow-lg shrink-0">
              <RectangleVertical className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-xs font-bold uppercase tracking-wider text-amber-400 font-mono">
                  Share Studio
                </span>
                <span className="hidden sm:inline-block text-[10px] px-2 py-0.5 rounded-full bg-amber-400/15 text-amber-300 font-mono">
                  9:16 & 1:1 HD Exporter
                </span>
              </div>
              <h3 className="text-base sm:text-lg font-serif font-bold text-white leading-tight truncate">
                {archive.title}
              </h3>
            </div>
          </div>

          <button
            onClick={onClose}
            className="p-2 rounded-full bg-white/10 hover:bg-white/20 text-neutral-300 hover:text-white transition-colors cursor-pointer shrink-0 ml-2"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Studio Content Container with Smooth Scrolling */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            
            {/* Left Column: Live Canvas Preview & Quick Action Bar */}
            <div className="lg:col-span-6 flex flex-col items-center justify-center space-y-4">
              
              {/* Aspect Ratio Switcher (Story 9:16 vs Feed 1:1) */}
              <div className="flex items-center gap-1.5 p-1 bg-neutral-950 rounded-2xl border border-white/10 text-xs font-semibold w-full max-w-xs justify-center">
                <button
                  type="button"
                  onClick={() => setMode('story')}
                  className={`flex-1 py-2 px-3 rounded-xl transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
                    mode === 'story'
                      ? 'bg-amber-400 text-neutral-950 shadow-md font-bold'
                      : 'text-neutral-400 hover:text-white'
                  }`}
                >
                  <Smartphone className="w-3.5 h-3.5" />
                  <span>Story (9:16)</span>
                </button>

                <button
                  type="button"
                  onClick={() => setMode('post')}
                  className={`flex-1 py-2 px-3 rounded-xl transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
                    mode === 'post'
                      ? 'bg-amber-400 text-neutral-950 shadow-md font-bold'
                      : 'text-neutral-400 hover:text-white'
                  }`}
                >
                  <Layers className="w-3.5 h-3.5" />
                  <span>Post (1:1)</span>
                </button>
              </div>

              {/* Clean Preview Device Frame (No overlapping overlay text) */}
              <div className="relative group p-2 bg-neutral-950 rounded-2xl border border-white/10 shadow-2xl flex items-center justify-center max-h-[420px] sm:max-h-[460px] w-full overflow-hidden">
                <canvas
                  ref={canvasRef}
                  className={`rounded-xl object-contain shadow-lg ${
                    mode === 'story' ? 'max-h-[390px] sm:max-h-[430px] aspect-[9/16]' : 'max-h-[340px] sm:max-h-[380px] aspect-square'
                  }`}
                />
                
                {isRenderingCanvas && (
                  <div className="absolute inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center text-amber-300 text-xs font-mono gap-2 rounded-xl">
                    <RefreshCw className="w-4 h-4 animate-spin" />
                    <span>Rendering HD preview...</span>
                  </div>
                )}
              </div>

            </div>

            {/* Right Column: Customization Controls & Formatted Caption */}
            <div className="lg:col-span-6 space-y-5">
              
              {/* 1. Visual Style Selector */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-bold text-neutral-300 uppercase tracking-wider flex items-center gap-1.5">
                    <Palette className="w-3.5 h-3.5 text-amber-400" />
                    <span>1. Visual Theme</span>
                  </label>
                  <span className="text-[11px] text-neutral-400 font-mono">
                    {storyStyle === 'midnight' ? 'Midnight Film' : storyStyle === 'vintage' ? 'Vintage Polaroid' : 'Sunset Aurora'}
                  </span>
                </div>

                <div className="grid grid-cols-3 gap-2">
                  {[
                    { id: 'midnight', label: 'Midnight Film', desc: 'Obsidian & Gold' },
                    { id: 'vintage', label: 'Vintage Paper', desc: 'Polaroid Border' },
                    { id: 'aurora', label: 'Sunset Aurora', desc: 'Electric Glow' }
                  ].map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => setStoryStyle(s.id as any)}
                      className={`p-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                        storyStyle === s.id
                          ? 'border-amber-400 bg-amber-500/15 text-amber-300 ring-1 ring-amber-400'
                          : 'border-white/10 bg-neutral-950 text-neutral-400 hover:border-white/20'
                      }`}
                    >
                      <div className="text-xs font-bold leading-tight">{s.label}</div>
                      <div className="text-[10px] opacity-70 truncate">{s.desc}</div>
                    </button>
                  ))}
                </div>
              </div>

              {/* 1b. Card design */}
              <div className="space-y-2">
                <label className="text-xs font-bold text-neutral-300 uppercase tracking-wider flex items-center gap-1.5">
                  <Layers className="w-3.5 h-3.5 text-amber-400" />
                  <span>1b. Card Design</span>
                </label>
                <div className="grid grid-cols-2 gap-2">
                  {([{ id: 'classic', label: 'Classic', desc: 'Photo in a frame' },
                     { id: 'bleed', label: 'Photo-led', desc: 'Full-bleed, words below' },
                     { id: 'editorial', label: 'Editorial', desc: 'Big title, framed photo' },
                     { id: 'gallery', label: 'Gallery', desc: 'Small photo, lots of air' }] as const).map((option) => (
                    <button
                      key={option.id}
                      type="button"
                      onClick={() => setCardLayout(option.id)}
                      className={`p-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                        cardLayout === option.id
                          ? 'border-amber-400 bg-amber-500/15 text-amber-300 ring-1 ring-amber-400'
                          : 'border-white/10 bg-neutral-950 text-neutral-400 hover:border-white/20'
                      }`}
                    >
                      <div className="text-xs font-bold leading-tight">{option.label}</div>
                      <div className="text-[10px] opacity-70 truncate">{option.desc}</div>
                    </button>
                  ))}
                </div>
              </div>

              {/* 2. Photo Selector & Custom Upload */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-bold text-neutral-300 uppercase tracking-wider flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5 text-amber-400" />
                    <span>2. Cover Memory Photo</span>
                  </label>
                  
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="text-[11px] font-semibold text-amber-300 hover:text-amber-200 flex items-center gap-1 cursor-pointer bg-white/5 hover:bg-white/10 px-2 py-0.5 rounded-lg border border-white/10"
                  >
                    <Upload className="w-3 h-3" />
                    <span>Upload Custom</span>
                  </button>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={handlePhotoUpload}
                  />
                </div>

                <div className="flex items-center gap-2 overflow-x-auto pb-1.5 scrollbar-thin">
                  {uniquePhotos.map((url, i) => (
                    <button
                      key={`${url}-${i}`}
                      type="button"
                      onClick={() => setSelectedPhotoIndex(i)}
                      className={`relative w-14 h-14 rounded-xl overflow-hidden shrink-0 border-2 transition-all cursor-pointer ${
                        selectedPhotoIndex === i
                          ? 'border-amber-400 scale-105 shadow-md ring-2 ring-amber-400/40'
                          : 'border-white/10 opacity-60 hover:opacity-100'
                      }`}
                    >
                      <img src={url} alt="Cover option" className="w-full h-full object-cover" />
                    </button>
                  ))}
                </div>
              </div>

              {/* 2b. Words on the card */}
              <div className="space-y-2">
                <label className="text-xs font-bold text-neutral-300 uppercase tracking-wider flex items-center gap-1.5">
                  <PenLine className="w-3.5 h-3.5 text-amber-400" />
                  <span>Words on the card</span>
                </label>
                <textarea
                  value={cardCaption}
                  onChange={(event) => setCardCaption(event.target.value.slice(0, 140))}
                  rows={4}
                  placeholder="One line that belongs to your batch..."
                  className="w-full px-3 py-2 rounded-xl bg-neutral-950 border border-white/10 text-xs text-white placeholder-neutral-600 focus:outline-none focus:border-amber-400/50 resize-none"
                />
                <p className="text-[10px] text-neutral-600">{cardCaption.length}/140 · shown under the photo on the card</p>
              </div>

              {/* 3. Pre-Formatted Instagram Caption & Bio */}
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
                  <label className="text-xs font-bold text-neutral-300 uppercase tracking-wider flex items-center gap-1.5 whitespace-nowrap">
                    <FileText className="w-3.5 h-3.5 text-amber-400" />
                    <span>3. Ready-To-Paste Caption</span>
                  </label>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handleCopyLink}
                      className="text-xs font-semibold text-neutral-400 hover:text-white flex items-center gap-1 cursor-pointer whitespace-nowrap"
                    >
                      {copiedLink ? <Check className="w-3 h-3 text-emerald-400" /> : <Link className="w-3 h-3" />}
                      <span>{copiedLink ? 'Link Copied!' : 'Copy Link'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleCopyCaption}
                      className="text-xs font-semibold text-amber-400 hover:text-amber-300 flex items-center gap-1 cursor-pointer font-mono whitespace-nowrap"
                    >
                      {copiedCaption ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                      <span>{copiedCaption ? 'Copied Caption!' : 'Copy Caption'}</span>
                    </button>
                  </div>
                </div>

                <textarea
                  ref={captionBoxRef}
                  value={instagramCaption}
                  onChange={(event) => setCaptionDraft(event.target.value)}
                  rows={6}
                  className="w-full p-3 rounded-2xl bg-neutral-950 border border-white/10 text-xs font-mono text-neutral-300 leading-relaxed focus:outline-none focus:border-amber-400/40 resize-none overflow-hidden"
                />
                {captionDraft !== null && (
                  <button
                    type="button"
                    onClick={() => setCaptionDraft(null)}
                    className="text-[10px] text-neutral-500 hover:text-neutral-300 underline underline-offset-2 cursor-pointer"
                  >
                    Reset to the suggested caption
                  </button>
                )}
                <div className="rounded-2xl border border-pink-500/20 bg-gradient-to-r from-pink-500/10 via-purple-500/10 to-amber-500/10 p-3 space-y-2.5">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-pink-300">
                    <Instagram className="w-3.5 h-3.5" />
                    <span>A small creator note</span>
                  </div>
                  <p className="text-[11px] sm:text-xs text-neutral-300 leading-relaxed">
                    {PLATFORM_CONFIG.attribution.shareRequest.split(PLATFORM_CONFIG.author.displayHandle)[0]}
                    <a
                      href={PLATFORM_CONFIG.author.instagram}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="font-semibold text-amber-300 underline decoration-amber-300/50 underline-offset-2 transition-colors hover:text-amber-200"
                    >
                      {PLATFORM_CONFIG.author.displayHandle}
                    </a>
                    {PLATFORM_CONFIG.attribution.shareRequest.split(PLATFORM_CONFIG.author.displayHandle)[1]}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={handleCopyHandle}
                      className="px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-[11px] font-semibold text-white inline-flex items-center gap-1.5"
                    >
                      {copiedHandle ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                      {copiedHandle ? 'Tag copied' : `Copy ${PLATFORM_CONFIG.author.displayHandle}`}
                    </button>
                    <a
                      href={PLATFORM_CONFIG.author.instagramDm}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="px-3 py-1.5 rounded-lg bg-pink-500/15 hover:bg-pink-500/25 text-[11px] font-semibold text-pink-300 inline-flex items-center gap-1.5"
                    >
                      <Instagram className="w-3 h-3" />Follow or send a note
                    </a>
                  </div>
                </div>
                <p className="text-[10px] text-neutral-600 leading-relaxed">
                  Instagram controls the final editor. Add its Mention sticker to guarantee a tag notification.
                </p>
              </div>

              {/* 4. Complete Action Controls */}
              <div className="space-y-2 pt-1">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={handleDownloadCard}
                    disabled={isGenerating}
                    className="py-3 px-4 rounded-xl bg-amber-400 hover:bg-amber-300 text-neutral-950 font-bold text-xs flex items-center justify-center gap-2 cursor-pointer transition-all active:scale-95"
                  >
                    <Download className="w-4 h-4 text-neutral-950" />
                    <span>Download {mode === 'story' ? 'Story (9:16)' : 'Post (1:1)'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={handleCopyCaption}
                    className="py-3 px-4 rounded-xl bg-white/10 hover:bg-white/15 border border-white/15 text-white font-semibold text-xs flex items-center justify-center gap-2 cursor-pointer transition-all active:scale-95"
                  >
                    {copiedCaption ? <Check className="w-4 h-4 text-emerald-400" /> : <FileText className="w-4 h-4" />}
                    <span>{copiedCaption ? 'Caption Copied!' : 'Copy Caption & Tags'}</span>
                  </button>
                </div>
              </div>

            </div>

          </div>
        </div>

        {/* Pinned actions on phones: the download must never sit under the tip bar */}
        <div className="px-4 sm:px-6 pt-3 pb-1 bg-neutral-900 border-t border-white/10 flex items-center gap-2 flex-shrink-0">
          <button
            type="button"
            onClick={handleDownloadCard}
            disabled={isGenerating}
            className="flex-1 py-3 px-3 rounded-xl bg-amber-400 hover:bg-amber-300 text-neutral-950 font-bold text-xs flex items-center justify-center gap-1.5 active:scale-95 transition-all cursor-pointer disabled:opacity-70"
          >
            <Download className="w-4 h-4" />
            <span>Save {mode === 'story' ? 'Story (9:16)' : 'Post (1:1)'}</span>
          </button>
          <button
            type="button"
            onClick={handleCopyCaption}
            className="flex-1 py-3 px-3 rounded-xl bg-white/10 hover:bg-white/15 border border-white/15 text-white font-semibold text-xs flex items-center justify-center gap-1.5 active:scale-95 transition-all cursor-pointer"
          >
            {copiedCaption ? <Check className="w-4 h-4 text-emerald-400" /> : <Copy className="w-4 h-4" />}
            <span>{copiedCaption ? 'Copied!' : 'Copy Caption'}</span>
          </button>
        </div>

        {/* Footer tip */}
        <div className="px-5 py-3 sm:px-6 bg-neutral-950/90 border-t border-white/10 flex items-center justify-between text-xs text-neutral-400 flex-shrink-0">
          <span className="flex items-start gap-1.5 pr-2 min-w-0">
            <Sparkles className="w-3.5 h-3.5 text-amber-400 shrink-0" />
            <span className="line-clamp-2 sm:line-clamp-none">Tip: in a story, add this archive link with the Link Sticker so friends reach it in one tap.</span>
          </span>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 rounded-xl bg-white/10 hover:bg-white/15 text-white text-xs font-semibold cursor-pointer shrink-0 transition-colors"
          >
            Done
          </button>
        </div>

      </div>
    </div>
  );
};
