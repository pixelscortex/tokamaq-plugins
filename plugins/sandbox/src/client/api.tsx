import * as code from "plugin:code/client";
import { after } from "@tokamaq/sdk/client";
import * as chat from "plugin:chat/client";
import { ThreadSandboxFloating } from "./thread-sandbox";

export const ThreadSandbox = after(chat.find("ScrollArea"), (props) => (
  <ThreadSandboxFloating threadId={props.threadId} />
));

export const CodeThreadSandbox = after(
  code.find("ScrollArea", { in: "CodeThreadStage" }),
  (props) => <ThreadSandboxFloating threadId={props.thread._id} />,
);
