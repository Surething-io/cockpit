// The ONE cron grammar: validation and evaluation both go through parseCron, so
// an expression the API accepts is exactly an expression the scheduler can run.
// Numeric five-field cron with lists, ranges and steps; day-of-week 7 is Sunday
// (standard cron), so legacy entries such as `0 9 * * 1-7` keep firing.

export interface CronFields {
  minutes: number[]
  hours: number[]
  doms: number[]
  months: number[]
  dows: number[]
}

// [lowest, highest for "*" and open steps, highest literal]
const FIELDS: ReadonlyArray<readonly [number, number, number]> = [
  [0, 59, 59], [0, 23, 23], [1, 31, 31], [1, 12, 12], [0, 6, 7],
]

function parseField(field: string, [min, max, literalMax]: readonly [number, number, number], dow: boolean): number[] | null {
  const values = new Set<number>()
  for (const part of field.split(",")) {
    const match = /^(\*|\d{1,2})(?:-(\d{1,2}))?(?:\/(\d{1,2}))?$/.exec(part)
    if (!match) return null
    const [, from, to, stepText] = match
    if (from === "*" && to !== undefined) return null
    const step = stepText === undefined ? 1 : Number(stepText)
    if (step <= 0) return null
    const start = from === "*" ? min : Number(from)
    const end = to !== undefined ? Number(to) : from === "*" || stepText !== undefined ? max : start
    if (start < min || start > literalMax || end > literalMax || start > end) return null
    for (let i = start; i <= end; i += step) values.add(dow && i === 7 ? 0 : i)
  }
  return [...values].sort((a, b) => a - b)
}

export function parseCron(expr: string): CronFields | null {
  const parts = expr.trim().split(/\s+/)
  if (parts.length !== 5) return null
  const fields = parts.map((part, index) => parseField(part, FIELDS[index], index === 4))
  if (fields.some(field => field === null)) return null
  const [minutes, hours, doms, months, dows] = fields as number[][]
  return { minutes, hours, doms, months, dows }
}

export function validTaskCron(expr: string): boolean {
  return parseCron(expr) !== null
}
