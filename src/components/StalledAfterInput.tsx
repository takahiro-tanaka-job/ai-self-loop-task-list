import { useBoardStore } from '../store/boardStore'

export function StalledAfterInput() {
  const days = useBoardStore((s) => s.stalledAfterDays)
  const setStalledAfterDays = useBoardStore((s) => s.setStalledAfterDays)

  return (
    <label className="column-setting">
      滞留日数
      <input
        type="number"
        min={1}
        step={1}
        inputMode="numeric"
        value={days ?? ''}
        placeholder="なし"
        onChange={(e) => {
          const raw = e.target.value
          setStalledAfterDays(raw === '' ? null : Number(raw))
        }}
        aria-label="Doingで滞留とみなす日数"
      />
    </label>
  )
}
