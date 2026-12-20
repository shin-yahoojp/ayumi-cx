const TWO_HOURS_MS = 2 * 60 * 60 * 1000
const realNow = Date.now.bind(Date)
Date.now = () => realNow() + TWO_HOURS_MS
