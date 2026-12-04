/**
 * Performance Metrics Integration — Beer's Achievement + CUSUM drift detection.
 *
 * What reads these numbers (checked 2026-11-30):
 * - getProductivity() rides the governance report and the `governance.status` frame as
 *   `productivity`, and from there the ledger. It is NOT S5's productivityRatio: that
 *   input is held at 0.8 (`S5_PRODUCTIVITY_HELD` in conversationLoop.ts), because the
 *   measured ratio would let rule C5 (ruleBasedS5.ts) fire after any turn without a tool
 *   call. Kept held by the owner's decision of 2026-12-03 (decision sheet row 5,
 *   docs/reviews/2026-11-30-unwired-code-decisions.md).
 * - getHealthStatus() is S5's performanceHealth, mapped Red/Amber/Green to
 *   healthy/warning/critical (toPerformanceHealth). Rule I3 reads any value that is not
 *   'healthy'; C5 reads 'critical'.
 * - CUSUM drift sets isDriftDetected() and emits a DriftDetected domain event on the bus.
 *   Nothing starts an S3* audit cycle on it; the S5 input reads driftDetected.
 */

import { metrics } from '../cybernetics-core/src/index.js'
import { getEventBus } from './eventBus.js'
import { events, NodeId, TrendDirection } from '../cybernetics-core/src/index.js'

/**
 * The S5 reading of the health colour. Amber is a warning, not a failure: rule
 * I3 reads 'warning' and C5 reads 'critical'. The loop used to compare the
 * colour with 'yellow', so amber reported as critical and 'warning' was never
 * produced (verificationAndHealth.test.ts).
 */
export function toPerformanceHealth(status: 'red' | 'amber' | 'green'): 'healthy' | 'warning' | 'critical' {
  return status === 'green' ? 'healthy' : status === 'amber' ? 'warning' : 'critical'
}

export class PerformanceMetricsIntegration {
  /** CUSUM detector for tool failure rate drift */
  readonly failureCusum: InstanceType<typeof metrics.CusumDetector>

  private nodeId: InstanceType<typeof NodeId>
  private tasksCompleted = 0
  private tasksAttempted = 0
  private estimatedCapacity = 10 // based on model tier + context remaining
  private _driftDetected = false

  constructor(nodeId: InstanceType<typeof NodeId>) {
    this.nodeId = nodeId
    // CUSUM: threshold=3.0 (3 sigma), slack=0.5
    this.failureCusum = new metrics.CusumDetector(3.0, 0.5)
  }

  /**
   * Record a task attempt. Call when user sends a message.
   */
  recordTaskAttempt(): void {
    this.tasksAttempted++
  }

  /**
   * Record a task completion. Call when model returns end_turn after tool use.
   */
  recordTaskCompletion(): void {
    this.tasksCompleted++
  }

  /**
   * Update estimated capacity based on model tier and remaining context.
   * No caller: nothing gives capacity a real source yet. Kept by the owner's decision of
   * 2026-12-03 (decision sheet row 6, docs/reviews/2026-11-30-unwired-code-decisions.md);
   * the inference-engine design gives capacity a real source later.
   */
  updateCapacity(modelTier: string, contextRemaining: number): void {
    // Simple heuristic: advanced models with more context can handle more tasks
    const tierMultiplier = modelTier === 'advanced' ? 1.5 : modelTier === 'standard' ? 1.0 : 0.5
    this.estimatedCapacity = Math.max(1, Math.ceil(contextRemaining * 20 * tierMultiplier))
  }

  /**
   * Feed a failure rate deviation to the CUSUM detector.
   * Returns true if drift is detected.
   *
   * Effect: drift sets the flag read by isDriftDetected() and emits a DriftDetected event.
   * No audit cycle is started by it.
   */
  updateFailureRate(currentRate: number, expectedRate: number): boolean {
    const deviation = currentRate - expectedRate
    this._driftDetected = this.failureCusum.update(deviation)

    if (this._driftDetected) {
      getEventBus().emit(events.DomainEvent.driftDetected(
        this.nodeId,
        'tool_failure_rate',
        deviation,
        deviation > 0 ? TrendDirection.Rising : TrendDirection.Falling,
      ))
    }

    return this._driftDetected
  }

  /**
   * Get Beer's Achievement metrics.
   */
  getAchievement(): InstanceType<typeof metrics.Achievement> {
    // Enforce a <= c <= p
    const a = this.tasksCompleted
    const c = Math.max(a, this.tasksAttempted)
    const p = Math.max(c, this.estimatedCapacity)
    return new metrics.Achievement(a, c, p)
  }

  /**
   * Get performance indices (productivity, latency, performance).
   */
  getIndices(): ReturnType<typeof metrics.performanceIndicesFromAchievement> {
    return metrics.performanceIndicesFromAchievement(this.getAchievement())
  }

  /**
   * Beer's productivity (actuality over capability): the share of attempted turns
   * that completed, which here means called a tool. Recorded on the governance
   * report (F270); see the header for why S5's rules do not read it. Returns null
   * while no task has been attempted: no reading is not a reading of zero.
   */
  getProductivity(): number | null {
    if (this.tasksAttempted === 0) return null
    return this.getIndices().productivity
  }

  /**
   * Get performance health as a color status.
   *
   * BEHAVIORAL EFFECT:
   * - Red (< 0.3): triggers S3 advisor
   * - Amber (< 0.6): triggers S4 advisor
   * - Green: no intervention
   */
  getHealthStatus(): 'red' | 'amber' | 'green' {
    const indices = this.getIndices()
    const health = metrics.performanceHealth(indices)
    if (health < 0.3) return 'red'
    if (health < 0.6) return 'amber'
    return 'green'
  }

  /** Has CUSUM detected drift? */
  isDriftDetected(): boolean {
    return this._driftDetected
  }

  /**
   * Reset CUSUM detector after addressing drift. No caller. Kept by the owner's decision of
   * 2026-12-03 (decision sheet row 6, docs/reviews/2026-11-30-unwired-code-decisions.md).
   */
  resetDrift(): void {
    this.failureCusum.reset()
    this._driftDetected = false
  }
}
