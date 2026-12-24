export interface SelectionCommand {
  op: 'read' | 'append' | 'replace' | 'remove' | 'preview';
  indices?: number[];
  version?: number;
}

// Routing credentials stay between the MCP process and the local hub.
export interface SelectionRequest extends SelectionCommand {
  binding: string;
  proof?: string;
  fresh?: boolean;
}

export interface SelectionReply {
  code: string;
  indices?: number[];
  version?: number;
  lineCount?: number;
  challenge?: string;
}

export type SelectionPaneMessage =
  | { type: 'selection-prompt'; challenge: string | null }
  | { type: 'selection-command'; requestId: string; request: SelectionCommand };
