import { type AgentTool } from "@otter/runtime/tools";
import { readingTools } from "./reading.ts";
import { changeTools } from "./changes.ts";
import { composeTools } from "./compose.ts";

export const mailTools: AgentTool[] = [...readingTools, ...changeTools, ...composeTools];
