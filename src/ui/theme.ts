export const theme = {
  accent: '#F5A65B',
  secondary: '#8BD3DD',
  success: '#78C091',
  warning: '#FFD166',
  muted: '#8B93A7',
  danger: '#F07178',
} as const

export const CAT = String.raw` /\_/\\
( o.o )
 > ^ <`

export function shortPath(cwd: string, home: string): string {
  return cwd === home ? '~' : cwd.startsWith(`${home}/`) ? `~/${cwd.slice(home.length + 1)}` : cwd
}
