export class TableStructure {
  constructor(
    public name: string,
    public columns: string[],
    public rows: string[][],
  ) {}

  toToon(): string {
    const header = `--- ${this.name}`;
    const colRow = this.columns.join(" | ");
    const dataRows = this.rows.map((r) => r.join(" | ")).join("\n");
    return `${header}\n${colRow}${dataRows ? "\n" + dataRows : ""}`;
  }

  isEmpty(): boolean {
    return this.rows.length === 0;
  }
}
