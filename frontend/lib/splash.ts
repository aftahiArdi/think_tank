// iOS launch images for the installed app: [width, height, scale] in points.
// Generated into public/splash/ (dark background, app icon centred).
const SCREENS = [
  [375, 667, 2],
  [414, 736, 3],
  [375, 812, 3],
  [414, 896, 2],
  [414, 896, 3],
  [390, 844, 3],
  [428, 926, 3],
  [393, 852, 3],
  [430, 932, 3],
  [402, 874, 3],
  [440, 956, 3],
  [420, 912, 3],
] as const;

export const startupImages = SCREENS.map(([w, h, s]) => ({
  url: `/splash/${w * s}x${h * s}.png`,
  media: `(device-width: ${w}px) and (device-height: ${h}px) and (-webkit-device-pixel-ratio: ${s}) and (orientation: portrait)`,
}));
