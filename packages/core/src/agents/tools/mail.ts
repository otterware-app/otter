import { type AgentTool } from "./tool.ts";
import { readingTools } from "./mail-reading.ts";
import { changeTools } from "./mail-changes.ts";
import { composeTools } from "./mail-compose.ts";

export const mailTools: AgentTool[] = [...readingTools, ...changeTools, ...composeTools];
export { labelsOf, labelId } from "./mail-input.ts";
