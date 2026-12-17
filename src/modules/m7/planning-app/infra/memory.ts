// 테스트·예제용 메모리 저장소. DB 제약(스냅숏 하나만 ACTIVE, sourceKey 고유, 전기 append-only)을 흉내 냅니다.
import type { Completion, ProdLine } from "../../production-order";
import type { MrpResult, RequirementSnapshot } from "../../mrp";
import type { ConsumptionPosting, ExportBatch, ReconIssue } from "../../consumption";
import type { PlanningStore, StockSnapshot } from "..";

export class MemoryPlanningStore implements PlanningStore {
  lines = new Map<string, ProdLine>();
  snapshots: RequirementSnapshot[] = [];
  completionList: Completion[] = [];
  postingList: ConsumptionPosting[] = [];
  exportList: ExportBatch[] = [];
  stockList: StockSnapshot[] = [];
  issueList: ReconIssue[] = [];
  runs: (MrpResult & { id: string })[] = [];

  async getLine(id: string) { return this.lines.get(id) ?? null; }
  async listLines() { return [...this.lines.values()]; }
  async saveLine(l: ProdLine) { this.lines.set(l.id, l); }
  async activeSnapshot(lineId: string) { return this.snapshots.find((s) => s.poLineId === lineId && s.status === "ACTIVE") ?? null; }
  async saveSnapshot(s: RequirementSnapshot, line: ProdLine) {
    this.snapshots = this.snapshots.map((x) => (x.poLineId === s.poLineId && x.status === "ACTIVE" ? { ...x, status: "SUPERSEDED" as const } : x));
    this.snapshots.push(s);
    this.lines.set(line.id, line);
  }
  async completions(lineId: string) { return this.completionList.filter((c) => c.poLineId === lineId); }
  async saveCompletion(c: Completion, p: ConsumptionPosting[], i: ReconIssue[], line: ProdLine) {
    if (this.completionList.some((x) => x.poLineId === c.poLineId && x.sourceKey === c.sourceKey)) throw new Error("unique sourceKey");
    this.completionList.push(c);
    this.postingList.push(...p);
    this.issueList.push(...i);
    this.lines.set(line.id, line);
  }
  async postings() { return [...this.postingList]; }
  async saveExport(b: ExportBatch, ids: string[]) {
    this.exportList.push(b);
    const set = new Set(ids);
    this.postingList = this.postingList.map((p) => (set.has(p.id) ? { ...p, status: "EXPORTED" as const, exportBatchId: b.id } : p));
  }
  async getExport(id: string) { return this.exportList.find((b) => b.id === id) ?? null; }
  async confirmExport(id: string, by: string, at: Date) {
    this.exportList = this.exportList.map((b) => (b.id === id ? { ...b, confirmedAt: at, confirmedBy: by } : b));
    this.postingList = this.postingList.map((p) => (p.exportBatchId === id ? { ...p, status: "CONFIRMED_IN_ECOUNT" as const } : p));
  }
  async latestStock() { return this.stockList[this.stockList.length - 1] ?? null; }
  async findStockBySha(sha: string) { return this.stockList.find((s) => s.fileSha256 === sha) ?? null; }
  async saveStock(s: StockSnapshot) { this.stockList.push(s); }
  async issues() { return [...this.issueList]; }
  async saveMrpRun(r: MrpResult & { id: string }) { this.runs.push(r); }
}
