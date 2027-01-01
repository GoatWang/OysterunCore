/**
 * P908: Shared terminal QR renderer with 4-module white quiet zone,
 * explicit white-on-black ANSI half-blocks (no light-theme inversion),
 * live TTY dimension fit check, scale selection (s in {2, 1}),
 * NO_COLOR / TERM=dumb handling, and zero broken/wrapped QR output.
 */

import { QR_QUIET_ZONE_MODULES, createQrMatrix } from "./qr-wire.mjs";

export const ANSI_WHITE_ON_BLACK = "\x1b[0;97;40m";
export const ANSI_RESET = "\x1b[0m";

export function isTerminalColorDisabled({ env = process.env } = {}) {
  if (env && env.NO_COLOR !== undefined && env.NO_COLOR !== "") {
    return true;
  }
  const term = String(env?.TERM || "").trim().toLowerCase();
  if (term === "dumb") {
    return true;
  }
  return false;
}

/**
 * Build a 2D boolean bitmap (true = dark/black, false = light/white) with
 * quietZone white modules on all 4 sides and integer module scale s in {1, 2}.
 */
export function buildPaddedQrBitmap(text, { quietZone = QR_QUIET_ZONE_MODULES, scale = 1 } = {}) {
  const s = scale === 2 ? 2 : 1;
  const { moduleCount, qrVersion, byteLength, isDark } = createQrMatrix(text);
  const padded = moduleCount + quietZone * 2;
  const side = padded * s;
  const rows = [];
  for (let py = 0; py < padded; py += 1) {
    const line = new Array(side);
    const my = py - quietZone;
    for (let px = 0; px < padded; px += 1) {
      const mx = px - quietZone;
      const dark =
        my >= 0 && my < moduleCount && mx >= 0 && mx < moduleCount ? Boolean(isDark(my, mx)) : false;
      const base = px * s;
      for (let k = 0; k < s; k += 1) {
        line[base + k] = dark;
      }
    }
    for (let k = 0; k < s; k += 1) {
      rows.push(line);
    }
  }
  return {
    moduleCount,
    qrVersion,
    byteLength,
    quietZone,
    scale: s,
    width: side,
    height: side,
    rows,
  };
}

/**
 * Render a padded bitmap to half-block text lines.
 * Polarity matches white foreground on black background:
 *   light/light -> █
 *   light/dark  -> ▀
 *   dark/light  -> ▄
 *   dark/dark   -> ' '
 */
export function renderQrBitmapToHalfBlocks(bitmap, { useColor = true } = {}) {
  const { width, height, rows } = bitmap;
  const lines = [];
  for (let y = 0; y < height; y += 2) {
    const topRow = rows[y];
    const bottomRow = y + 1 < height ? rows[y + 1] : null;
    let line = "";
    for (let x = 0; x < width; x += 1) {
      const topDark = Boolean(topRow[x]);
      // Odd bottom row pads with white (false).
      const bottomDark = bottomRow ? Boolean(bottomRow[x]) : false;
      if (!topDark && !bottomDark) line += "█";
      else if (!topDark && bottomDark) line += "▀";
      else if (topDark && !bottomDark) line += "▄";
      else line += " ";
    }
    if (useColor) {
      lines.push(`${ANSI_WHITE_ON_BLACK}${line}${ANSI_RESET}`);
    } else {
      lines.push(line);
    }
  }
  return `${lines.join("\n")}\n`;
}

export function computeMinimumTerminalSize(moduleCount, { quietZone = QR_QUIET_ZONE_MODULES, reservedRows = 2 } = {}) {
  const padded = moduleCount + quietZone * 2;
  const minColumns = padded + 1;
  const minRows = Math.ceil(padded / 2) + reservedRows;
  return { padded, minColumns, minRows };
}

/**
 * Plan and optionally render a terminal QR code according to live TTY dimensions,
 * color availability, and reserved row budget. Never emits wrapped/broken QR
 * codes or raw payload secrets when the terminal cannot display a scannable QR.
 */
export function planTerminalQrRender(
  text,
  {
    stdout = process.stdout,
    env = process.env,
    reservedRows = 2,
    fallbackAction = "open the local Oysterun web page",
  } = {}
) {
  const { moduleCount, qrVersion, byteLength } = createQrMatrix(text);
  const { padded, minColumns, minRows } = computeMinimumTerminalSize(moduleCount, {
    quietZone: QR_QUIET_ZONE_MODULES,
    reservedRows,
  });

  const isTTY = Boolean(stdout?.isTTY);
  const colorDisabled = isTerminalColorDisabled({ env });

  if (!isTTY) {
    // Non-TTY pipe: emit plain uncolored scale-1 half-blocks with 4-module white quiet zone
    // so scripted tests / pipe consumers stay compatible without ANSI escape noise.
    const bitmap = buildPaddedQrBitmap(text, { quietZone: QR_QUIET_ZONE_MODULES, scale: 1 });
    return {
      rendered: true,
      isTTY: false,
      useColor: false,
      scale: 1,
      moduleCount,
      qrVersion,
      byteLength,
      width: bitmap.width,
      height: Math.ceil(bitmap.height / 2),
      minColumns,
      minRows,
      output: renderQrBitmapToHalfBlocks(bitmap, { useColor: false }),
      reason: "non_tty_plain",
      guidance: null,
    };
  }

  if (colorDisabled) {
    return {
      rendered: false,
      isTTY: true,
      useColor: false,
      scale: null,
      moduleCount,
      qrVersion,
      byteLength,
      minColumns,
      minRows,
      output: null,
      reason: "color_disabled",
      guidance: `Terminal QR skipped because ANSI color is disabled (NO_COLOR / TERM=dumb). Enable terminal color or ${fallbackAction}.`,
    };
  }

  const columns = Number(stdout?.columns);
  const rows = Number(stdout?.rows);
  if (!Number.isInteger(columns) || columns <= 0 || !Number.isInteger(rows) || rows <= 0) {
    return {
      rendered: false,
      isTTY: true,
      useColor: true,
      scale: null,
      moduleCount,
      qrVersion,
      byteLength,
      minColumns,
      minRows,
      output: null,
      reason: "unknown_size",
      guidance: `Terminal size is unknown; resize to at least ${minColumns}×${minRows} to show the QR code, or ${fallbackAction}.`,
    };
  }

  let chosenScale = null;
  for (const s of [2, 1]) {
    const width = s * padded;
    const height = Math.ceil(width / 2);
    if (width <= columns - 1 && height <= rows - reservedRows) {
      chosenScale = s;
      break;
    }
  }

  if (chosenScale === null) {
    return {
      rendered: false,
      isTTY: true,
      useColor: true,
      scale: null,
      columns,
      rows,
      moduleCount,
      qrVersion,
      byteLength,
      minColumns,
      minRows,
      output: null,
      reason: "too_small",
      guidance: `Terminal is ${columns}×${rows}; resize to at least ${minColumns}×${minRows} to display the QR code, or ${fallbackAction}.`,
    };
  }

  const bitmap = buildPaddedQrBitmap(text, { quietZone: QR_QUIET_ZONE_MODULES, scale: chosenScale });
  return {
    rendered: true,
    isTTY: true,
    useColor: true,
    scale: chosenScale,
    columns,
    rows,
    moduleCount,
    qrVersion,
    byteLength,
    width: bitmap.width,
    height: Math.ceil(bitmap.height / 2),
    minColumns,
    minRows,
    output: renderQrBitmapToHalfBlocks(bitmap, { useColor: true }),
    reason: "rendered",
    guidance: null,
  };
}

/**
 * Convenience wrapper that writes either the rendered QR or the single-line
 * guidance to writeFn (or stdout.write) and returns the plan result.
 */
export function writeTerminalQr(
  text,
  {
    stdout = process.stdout,
    env = process.env,
    reservedRows = 2,
    fallbackAction = "open the local Oysterun web page",
    write = null,
  } = {}
) {
  const plan = planTerminalQrRender(text, { stdout, env, reservedRows, fallbackAction });
  const emit = write || ((chunk) => stdout.write(chunk));
  if (plan.rendered) {
    emit(plan.output);
  } else if (plan.guidance) {
    emit(`  ${plan.guidance}\n`);
  }
  return plan;
}
