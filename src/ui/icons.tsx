import type { ReactNode } from 'react'

function Icon({ children, size = 18 }: { children: ReactNode; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {children}
    </svg>
  )
}

export const PlayIcon = () => <Icon><path d="M7 4.5v15l12-7.5z" fill="currentColor" /></Icon>
export const PauseIcon = () => <Icon><path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" fill="currentColor" stroke="none" /></Icon>
export const RestartIcon = () => <Icon><path d="M6 5v14M19 5.5 9.5 12l9.5 6.5z" /></Icon>
export const LoopIcon = () => <Icon size={16}><path d="M17 2.5 20.5 6 17 9.5" /><path d="M3.5 11.5V10a4 4 0 0 1 4-4h13" /><path d="M7 21.5 3.5 18 7 14.5" /><path d="M20.5 12.5V14a4 4 0 0 1-4 4h-13" /></Icon>
export const MetronomeIcon = () => <Icon size={16}><path d="M8.5 3h7l4 18h-15z" /><path d="M12 17 17.5 7" /><path d="M6.5 17h11" /></Icon>
export const SettingsIcon = () => <Icon><path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0" /><circle cx="16" cy="6" r="2" /><circle cx="10" cy="12" r="2" /><circle cx="18" cy="18" r="2" /></Icon>
/** A mixing desk's faders: the studio. */
export const StudioIcon = () => <Icon><path d="M6 3v18M12 3v18M18 3v18" /><path d="M3.5 15h5M9.5 8h5M15.5 12.5h5" strokeWidth={3} /></Icon>
export const LibraryIcon = () => <Icon><path d="M9 18V5l12-2v13" /><circle cx="6" cy="18" r="3" /><circle cx="18" cy="16" r="3" /></Icon>
export const CloseIcon = () => <Icon size={14}><path d="M6 6l12 12M18 6 6 18" /></Icon>
export const HomeIcon = () => <Icon><path d="M3 10.5 12 3l9 7.5" /><path d="M5 9.5V21h14V9.5" /></Icon>
export const OpenFileIcon = () => <Icon><path d="M14 3H6.5A1.5 1.5 0 0 0 5 4.5v15A1.5 1.5 0 0 0 6.5 21h11a1.5 1.5 0 0 0 1.5-1.5V8z" /><path d="M14 3v5h5" /><path d="M12 17v-6M9.5 13.5 12 11l2.5 2.5" /></Icon>
/** A keyboard: the keys under the staff. */
export const KeysIcon = () => <Icon size={17}><rect x="2.5" y="5" width="19" height="14" rx="1.5" /><path d="M8 5v14M13 5v14M18 5v14" /><path d="M6.5 5h3v7h-3zM15.5 5h3v7h-3z" fill="currentColor" stroke="none" /></Icon>
/** Staff layouts: systems down a page, two pages side by side, one long line. */
export const PageIcon = () => <Icon size={15}><rect x="5" y="3" width="14" height="18" rx="1.5" /><path d="M8.5 8h7M8.5 12h7M8.5 16h7" /></Icon>
export const BookIcon = () => <Icon size={15}><path d="M12 6.5c-2-1.6-5-2-8.5-1.5v14c3.5-.5 6.5-.1 8.5 1.5 2-1.6 5-2 8.5-1.5V5c-3.5-.5-6.5-.1-8.5 1.5z" /><path d="M12 6.5v13.5" /></Icon>
export const StripIcon = () => <Icon size={15}><rect x="2" y="8" width="20" height="8" rx="1.5" /><path d="M5 12h14" /></Icon>
/** What I play: a notehead on the cursor, across the staff. */
export const PlayedIcon = () => (
  <Icon size={15}>
    <path d="M3 7.5h18M3 12h18M3 16.5h18" strokeWidth={1.3} opacity={0.5} />
    <path d="M12 3v18" strokeWidth={1.6} opacity={0.65} />
    <ellipse cx="12" cy="12" rx="4.2" ry="3" transform="rotate(-20 12 12)" fill="currentColor" stroke="none" />
  </Icon>
)
/** Speeding up: the tempo rises after clean passes. */
export const SpeedUpIcon = () => <Icon size={14}><path d="M4 17 10 11l4 4 6-6" /><path d="M15 9h5v5" /></Icon>
/** The GitHub mark (Octicons, MIT; a GitHub trademark, used to link to the project's repository). */
export const GitHubIcon = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden>
    <path d="M6.766 11.328c-2.063-.25-3.516-1.734-3.516-3.656 0-.781.281-1.625.75-2.188-.203-.515-.172-1.609.063-2.062.625-.078 1.468.25 1.968.703.594-.187 1.219-.281 1.985-.281.765 0 1.39.094 1.953.265.484-.437 1.344-.765 1.969-.687.218.422.25 1.515.046 2.047.5.593.766 1.39.766 2.203 0 1.922-1.453 3.375-3.547 3.64.531.344.89 1.094.89 1.954v1.625c0 .468.391.734.86.547C13.781 14.359 16 11.53 16 8.03 16 3.61 12.406 0 7.984 0 3.563 0 0 3.61 0 8.031a7.88 7.88 0 0 0 5.172 7.422c.422.156.828-.125.828-.547v-1.25c-.219.094-.5.156-.75.156-1.031 0-1.64-.562-2.078-1.609-.172-.422-.36-.672-.719-.719-.187-.015-.25-.093-.25-.187 0-.188.313-.328.625-.328.453 0 .844.281 1.25.86.313.452.64.655 1.031.655s.641-.14 1-.5c.266-.265.47-.5.657-.656" />
  </svg>
)
