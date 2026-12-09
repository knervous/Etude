import { useEffect, useRef, useState, type ReactNode } from 'react'

/** A button that opens a panel below it; closes on Escape or a click outside. */
export function Popover(props: { label: string; button: ReactNode; className?: string; buttonClass?: string; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const down = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false)
    }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    window.addEventListener('pointerdown', down)
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('pointerdown', down)
      window.removeEventListener('keydown', key)
    }
  }, [open])
  return (
    <div className="popover-wrap" ref={ref}>
      <button
        className={`${props.buttonClass ?? 'icon-button'} ${open ? 'open' : ''}`}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={props.label}
        title={props.label}
        onClick={() => setOpen((o) => !o)}
      >
        {props.button}
      </button>
      {open && (
        <div className={`popover ${props.className ?? ''}`} role="dialog" aria-label={props.label}>
          {props.children}
        </div>
      )}
    </div>
  )
}
