// lib/overlayParams.ts
// Query params for the OBS/vMix broadcast overlay:
//   /auction/<roomId>/overlay?theme=dark|light&safe=1
// There is one layout (full screen); a `mode` on an older saved URL is ignored.

export type OverlayTheme = 'dark' | 'light';

export interface OverlayParams {
  theme: OverlayTheme;
  /** Inset content into the broadcast title-safe area. */
  safe: boolean;
}

type RawParams = Record<string, string | string[] | undefined>;

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/** Unknown or missing values fall back to dark, no safe margins. */
export function parseOverlayParams(params: RawParams): OverlayParams {
  const theme = first(params.theme);
  return {
    theme: theme === 'light' ? 'light' : 'dark',
    safe: first(params.safe) === '1',
  };
}

export function overlayUrl(origin: string, roomId: string, params: OverlayParams): string {
  const query = new URLSearchParams({
    theme: params.theme,
    ...(params.safe ? { safe: '1' } : {}),
  });
  return `${origin}/auction/${roomId}/overlay?${query.toString()}`;
}
