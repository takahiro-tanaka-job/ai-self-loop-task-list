import { STATUS_LABELS, useBoardStore, type WipStatus } from '../store/boardStore'

export function WipLimitInput({ status }: { status: WipStatus }) {
  const limit = useBoardStore((s) => s.wipLimits[status])
  const setWipLimit = useBoardStore((s) => s.setWipLimit)

  return (
    <label className="column-setting">
      WIP上限
      <input
        type="number"
        min={1}
        step={1}
        inputMode="numeric"
        value={limit ?? ''}
        placeholder="なし"
        onChange={(e) => {
          const raw = e.target.value
          if (raw === '') return setWipLimit(status, null)
          setWipLimit(status, Number(raw))
        }}
        aria-label={`${STATUS_LABELS[status]}のWIP上限`}
      />
    </label>
  )
}
