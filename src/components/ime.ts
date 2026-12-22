import type { KeyboardEvent } from 'react'

// True while the key belongs to an IME conversion (e.g. Enter confirming Japanese text).
// Safari ends the composition before this keydown, so isComposing is already false there
// and only the legacy keyCode 229 tells the key apart from a normal one.
export const isImeKey = (e: KeyboardEvent) => e.nativeEvent.isComposing || e.keyCode === 229
