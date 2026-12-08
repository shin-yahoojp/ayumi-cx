import { pulse } from '../pulse'

export function Buy({ sku }: { sku: string }) {
  return (
    <button
      onClick={() =>
        pulse.track('Clicked Buy', {
          sku,
          price_band: 'mid',
        })
      }
    >
      Buy
    </button>
  )
}
