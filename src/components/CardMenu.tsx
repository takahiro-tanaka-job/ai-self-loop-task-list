import { useEffect, useId, useRef, useState, type FocusEvent, type KeyboardEvent } from 'react'

export type CardMenuItem = {
  text: string
  label: string
  danger?: boolean
  onSelect: () => void
}

// Choices of which exactly one is selected
export type CardMenuChoices = {
  groupLabel: string
  choices: (CardMenuItem & { checked: boolean })[]
}

type Props = { label: string; items: (CardMenuItem | CardMenuChoices)[] }

const ITEM_SELECTOR = '[role="menuitem"], [role="menuitemradio"]'

export function CardMenu({ label, items }: Props) {
  const [open, setOpen] = useState(false)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const menuId = useId()

  const menuItems = () => [
    ...(menuRef.current?.querySelectorAll<HTMLButtonElement>(ITEM_SELECTOR) ?? []),
  ]

  useEffect(() => {
    if (open) menuRef.current?.querySelector<HTMLButtonElement>(ITEM_SELECTOR)?.focus()
  }, [open])

  const closeToButton = () => {
    buttonRef.current?.focus()
    setOpen(false)
  }

  const select = (item: CardMenuItem) => {
    // Focus the button first: an item that opens an input moves the focus on from there
    closeToButton()
    item.onSelect()
  }

  const onKeyDown = (e: KeyboardEvent) => {
    if (!open) {
      if (e.key !== 'ArrowDown') return
      e.preventDefault()
      setOpen(true)
      return
    }
    if (e.key === 'Escape') {
      e.preventDefault()
      closeToButton()
      return
    }
    const elements = menuItems()
    const current = elements.indexOf(document.activeElement as HTMLButtonElement)
    const targets: Record<string, number> = {
      ArrowDown: (current + 1) % elements.length,
      ArrowUp: (Math.max(current, 0) - 1 + elements.length) % elements.length,
      Home: 0,
      End: elements.length - 1,
    }
    if (!(e.key in targets)) return
    e.preventDefault()
    elements[targets[e.key]].focus()
  }

  const onBlur = (e: FocusEvent<HTMLDivElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false)
  }

  const renderItem = (item: CardMenuItem, checked?: boolean) => (
    <button
      key={item.text}
      type="button"
      role={checked === undefined ? 'menuitem' : 'menuitemradio'}
      aria-checked={checked}
      tabIndex={-1}
      className={item.danger ? 'danger' : undefined}
      onClick={() => select(item)}
      aria-label={item.label}
    >
      {item.text}
    </button>
  )

  return (
    <div
      className="card-menu"
      onKeyDown={onKeyDown}
      onBlur={onBlur}
      // Keep the focus where it is on press: Safari does not focus clicked buttons,
      // so the blur would close the menu before the click arrives
      onMouseDown={(e) => e.preventDefault()}
    >
      <button
        type="button"
        ref={buttonRef}
        onClick={() => (open ? closeToButton() : setOpen(true))}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={label}
      >
        …
      </button>
      {open && (
        <div id={menuId} ref={menuRef} className="card-menu-items" role="menu" aria-label={label}>
          {items.map((item) =>
            'choices' in item ? (
              <div
                key={item.groupLabel}
                role="group"
                aria-label={item.groupLabel}
                className="card-menu-choices"
              >
                {item.choices.map((choice) => renderItem(choice, choice.checked))}
              </div>
            ) : (
              renderItem(item)
            ),
          )}
        </div>
      )}
    </div>
  )
}
