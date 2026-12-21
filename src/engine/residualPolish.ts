export interface WatermarkRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function lumaAt(data: Uint8ClampedArray, idx: number): number {
  return 0.2126 * data[idx] + 0.7152 * data[idx + 1] + 0.0722 * data[idx + 2];
}

function resizeAlphaMapBilinear(
  alphaMap: Float32Array,
  targetW: number,
  targetH: number
): Float32Array {
  const srcSize = Math.round(Math.sqrt(alphaMap.length));
  if (srcSize * srcSize !== alphaMap.length || (srcSize === targetW && srcSize === targetH)) {
    return alphaMap;
  }
  const out = new Float32Array(targetW * targetH);
  for (let y = 0; y < targetH; y++) {
    const sy = ((y + 0.5) * srcSize) / targetH - 0.5;
    const y0 = clamp(Math.floor(sy), 0, srcSize - 1);
    const y1 = clamp(y0 + 1, 0, srcSize - 1);
    const fy = clamp(sy - y0, 0, 1);
    for (let x = 0; x < targetW; x++) {
      const sx = ((x + 0.5) * srcSize) / targetW - 0.5;
      const x0 = clamp(Math.floor(sx), 0, srcSize - 1);
      const x1 = clamp(x0 + 1, 0, srcSize - 1);
      const fx = clamp(sx - x0, 0, 1);
      const a00 = alphaMap[y0 * srcSize + x0];
      const a10 = alphaMap[y0 * srcSize + x1];
      const a01 = alphaMap[y1 * srcSize + x0];
      const a11 = alphaMap[y1 * srcSize + x1];
      out[y * targetW + x] =
        (a00 * (1 - fx) + a10 * fx) * (1 - fy) + (a01 * (1 - fx) + a11 * fx) * fy;
    }
  }
  return out;
}

function dilateMask(mask: Float32Array, width: number, height: number, radius: number): Float32Array {
  const out = new Float32Array(mask.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let maxVal = 0;
      const yMin = Math.max(0, y - radius);
      const yMax = Math.min(height - 1, y + radius);
      const xMin = Math.max(0, x - radius);
      const xMax = Math.min(width - 1, x + radius);
      for (let yy = yMin; yy <= yMax; yy++) {
        for (let xx = xMin; xx <= xMax; xx++) {
          if ((xx - x) * (xx - x) + (yy - y) * (yy - y) <= radius * radius) {
            const v = mask[yy * width + xx];
            if (v > maxVal) maxVal = v;
          }
        }
      }
      out[y * width + x] = maxVal;
    }
  }
  return out;
}

function boxBlurFloat(src: Float32Array, width: number, height: number, radius: number): Float32Array {
  const tmp = new Float32Array(src.length);
  const out = new Float32Array(src.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let sum = 0;
      let count = 0;
      for (let dx = -radius; dx <= radius; dx++) {
        const xx = clamp(x + dx, 0, width - 1);
        sum += src[y * width + xx];
        count++;
      }
      tmp[y * width + x] = sum / count;
    }
  }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let sum = 0;
      let count = 0;
      for (let dy = -radius; dy <= radius; dy++) {
        const yy = clamp(y + dy, 0, height - 1);
        sum += tmp[yy * width + x];
        count++;
      }
      out[y * width + x] = sum / count;
    }
  }
  return out;
}

function boxBlurRgba(data: Uint8ClampedArray, width: number, height: number, radius: number): Float32Array {
  const tmp = new Float32Array(width * height * 3);
  const out = new Float32Array(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let r = 0, g = 0, b = 0, count = 0;
      for (let dx = -radius; dx <= radius; dx++) {
        const xx = clamp(x + dx, 0, width - 1);
        const idx = (y * width + xx) * 4;
        r += data[idx];
        g += data[idx + 1];
        b += data[idx + 2];
        count++;
      }
      const o = (y * width + x) * 3;
      tmp[o] = r / count;
      tmp[o + 1] = g / count;
      tmp[o + 2] = b / count;
    }
  }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let r = 0, g = 0, b = 0, count = 0;
      for (let dy = -radius; dy <= radius; dy++) {
        const yy = clamp(y + dy, 0, height - 1);
        const idx = (yy * width + x) * 3;
        r += tmp[idx];
        g += tmp[idx + 1];
        b += tmp[idx + 2];
        count++;
      }
      const o = (y * width + x) * 3;
      out[o] = r / count;
      out[o + 1] = g / count;
      out[o + 2] = b / count;
    }
  }
  return out;
}

/**
 * Removes residual outline/halo smudges left after reverse alpha-blending
 * by inpainting the dilated watermark contour band from clean surrounding pixels
 * and transferring local highpass texture so repeating backgrounds stay crisp.
 */
export function polishWatermarkOutline(
  ctx: CanvasRenderingContext2D,
  position: WatermarkRect,
  alphaMap: Float32Array
): void {
  if (!ctx || !position || !alphaMap?.length) return;
  const roiW = Math.round(position.width);
  const roiH = Math.round(position.height);
  if (roiW <= 0 || roiH <= 0) return;

  const padding = Math.max(24, Math.round(Math.min(roiW, roiH) * 0.45));
  const padX = Math.max(0, Math.round(position.x) - padding);
  const padY = Math.max(0, Math.round(position.y) - padding);
  const padRight = Math.min(ctx.canvas.width, Math.round(position.x) + roiW + padding);
  const padBottom = Math.min(ctx.canvas.height, Math.round(position.y) + roiH + padding);
  const padW = padRight - padX;
  const padH = padBottom - padY;
  if (padW <= 8 || padH <= 8) return;

  const imageData = ctx.getImageData(padX, padY, padW, padH);
  const data = imageData.data;
  const original = new Uint8ClampedArray(data);

  const resizedAlpha = resizeAlphaMapBilinear(alphaMap, roiW, roiH);
  const rawMask = new Float32Array(padW * padH);
  const offsetX = Math.round(position.x) - padX;
  const offsetY = Math.round(position.y) - padY;

  for (let y = 0; y < roiH; y++) {
    const py = offsetY + y;
    if (py < 0 || py >= padH) continue;
    for (let x = 0; x < roiW; x++) {
      const px = offsetX + x;
      if (px < 0 || px >= padW) continue;
      const a = resizedAlpha[y * roiW + x] || 0;
      if (a > 0.005) {
        // Target ONLY the thin contour/outline ring with full weight
        const aL = resizedAlpha[y * roiW + Math.max(0, x - 1)] || 0;
        const aR = resizedAlpha[y * roiW + Math.min(roiW - 1, x + 1)] || 0;
        const aU = resizedAlpha[Math.max(0, y - 1) * roiW + x] || 0;
        const aD = resizedAlpha[Math.min(roiH - 1, y + 1) * roiW + x] || 0;
        const grad = Math.hypot(aR - aL, aD - aU);
        rawMask[py * padW + px] = clamp((grad - 0.015) * 14.0, 0, 1);
      }
    }
  }

  // Dilate by 4px to cover outer halo + inner dark ring without touching deep interior
  const dilated = dilateMask(rawMask, padW, padH, 4);
  const weights = boxBlurFloat(dilated, padW, padH, 1);

  // Initialize masked pixels from nearest clean neighbor so ring artifacts never seed the inpaint
  const buf = new Float32Array(padW * padH * 3);
  for (let i = 0; i < padW * padH; i++) {
    buf[i * 3] = original[i * 4];
    buf[i * 3 + 1] = original[i * 4 + 1];
    buf[i * 3 + 2] = original[i * 4 + 2];
  }
  for (let y = 0; y < padH; y++) {
    for (let x = 0; x < padW; x++) {
      const p = y * padW + x;
      if (weights[p] <= 0.05) continue;
      let sumR = 0, sumG = 0, sumB = 0, wSum = 0;
      for (let dy = -6; dy <= 6; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= padH) continue;
        for (let dx = -6; dx <= 6; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= padW) continue;
          const cp = yy * padW + xx;
          if (weights[cp] > 0.02) continue;
          const d2 = dx * dx + dy * dy;
          if (d2 === 0) continue;
          const wt = 1 / d2;
          sumR += original[cp * 4] * wt;
          sumG += original[cp * 4 + 1] * wt;
          sumB += original[cp * 4 + 2] * wt;
          wSum += wt;
        }
      }
      if (wSum > 0) {
        buf[p * 3] = sumR / wSum;
        buf[p * 3 + 1] = sumG / wSum;
        buf[p * 3 + 2] = sumB / wSum;
      }
    }
  }

  const iterations = Math.max(36, Math.round(Math.min(roiW, roiH) * 0.45));
  for (let iter = 0; iter < iterations; iter++) {
    for (let y = 1; y < padH - 1; y++) {
      for (let x = 1; x < padW - 1; x++) {
        const p = y * padW + x;
        const w = weights[p];
        if (w <= 0.05) continue;
        const idx = p * 3;
        const l = idx - 3;
        const r = idx + 3;
        const u = idx - padW * 3;
        const d = idx + padW * 3;
        for (let c = 0; c < 3; c++) {
          const avg = (buf[l + c] + buf[r + c] + buf[u + c] + buf[d + c]) * 0.25;
          buf[idx + c] = avg;
        }
      }
    }
  }

  // Compute low-frequency base of original to borrow clean highpass texture
  const base = boxBlurRgba(original, padW, padH, 3);
  const searchRadius = Math.max(8, Math.round(Math.min(roiW, roiH) / 6));

  for (let y = 0; y < padH; y++) {
    for (let x = 0; x < padW; x++) {
      const p = y * padW + x;
      const w = clamp(weights[p], 0, 1);
      if (w <= 0.02) continue;

      const idx3 = p * 3;
      const targetLuma = 0.2126 * buf[idx3] + 0.7152 * buf[idx3 + 1] + 0.0722 * buf[idx3 + 2];

      let bestPixel = -1;
      let bestCost = Number.POSITIVE_INFINITY;
      for (let dy = -searchRadius; dy <= searchRadius; dy += 2) {
        const yy = y + dy;
        if (yy < 0 || yy >= padH) continue;
        for (let dx = -searchRadius; dx <= searchRadius; dx += 2) {
          const xx = x + dx;
          if (xx < 0 || xx >= padW) continue;
          const cp = yy * padW + xx;
          if (weights[cp] > 0.02) continue;
          const cIdx4 = cp * 4;
          const cLuma = lumaAt(original, cIdx4);
          const dist = Math.hypot(dx, dy);
          const cost = Math.abs(cLuma - targetLuma) + dist * 0.35;
          if (cost < bestCost) {
            bestCost = cost;
            bestPixel = cp;
          }
        }
      }

      const idx4 = p * 4;
      const blend = clamp(w, 0, 1);
      for (let c = 0; c < 3; c++) {
        let repaired = buf[idx3 + c];
        if (bestPixel >= 0) {
          const hp = original[bestPixel * 4 + c] - base[bestPixel * 3 + c];
          repaired = clamp(repaired + hp * 0.85, 0, 255);
        }
        data[idx4 + c] = Math.round(clamp(original[idx4 + c] * (1 - blend) + repaired * blend, 0, 255));
      }
    }
  }

  ctx.putImageData(imageData, padX, padY);
}
