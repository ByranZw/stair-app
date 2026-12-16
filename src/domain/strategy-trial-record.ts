import {
  projectTrial,
  TRIAL_NAMES,
  validateTrialSnapshot,
  type TrialEvent,
  type TrialMarks,
  type TrialSnapshot,
} from './strategy-trial'
import { decimalInput, validDate } from './money'

/** 策略提醒有稳定标识，重复刷新时保留首次记录。 */
export interface TrialNotice {
  id: string
  date: string
  text: string
}

/** 对照账本随现有账本原子保存及备份，期初持仓独立于两条流水。 */
export interface StrategyTrial {
  id: string
  version: 1
  snapshot: TrialSnapshot
  actual: TrialEvent[]
  model: TrialEvent[]
  marks: TrialMarks
  notices: TrialNotice[]
  processed: string[]
}

/** 账本或导入恢复时重放两边，拒绝损坏的日期、标的或流水。 */
export function validateStrategyTrial(trial: StrategyTrial): void {
  if (
    trial.version !== 1 ||
    !Array.isArray(trial.actual) ||
    !Array.isArray(trial.model) ||
    !Array.isArray(trial.notices) ||
    !Array.isArray(trial.processed) ||
    !trial.marks ||
    Array.isArray(trial.marks)
  )
    throw new Error('策略对照数据结构不完整')
  validateTrialSnapshot(trial.snapshot)
  const unique = new Set<string>()
  for (const notice of trial.notices) {
    if (
      !notice ||
      typeof notice.id !== 'string' ||
      unique.has(notice.id) ||
      typeof notice.text !== 'string' ||
      notice.text.length > 500
    )
      throw new Error('策略提醒数据无效')
    validDate(notice.date)
    unique.add(notice.id)
  }
  if (
    trial.processed.some((key) => typeof key !== 'string' || !/^[\w:-]{1,64}$/.test(key)) ||
    new Set(trial.processed).size !== trial.processed.length
  )
    throw new Error('策略执行标识无效')
  for (const [code, mark] of Object.entries(trial.marks)) {
    if (!Object.prototype.hasOwnProperty.call(TRIAL_NAMES, code) || !mark)
      throw new Error('策略行情标的无效')
    validDate(mark.date)
    if (mark.date > trial.snapshot.endDate) throw new Error('行情超出对照期')
    decimalInput(mark.price, '估值单价')
  }
  projectTrial(trial.snapshot, trial.actual, trial.marks)
  projectTrial(trial.snapshot, trial.model, trial.marks)
}
