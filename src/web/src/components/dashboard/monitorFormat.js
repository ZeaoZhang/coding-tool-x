const number = new Intl.NumberFormat('zh-CN')
const currency = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 6 })

export function count(value) {
  return Number.isFinite(value) ? number.format(value) : '—'
}

export function cost(value) {
  return Number.isFinite(value) ? `$${currency.format(value)}` : '—'
}
