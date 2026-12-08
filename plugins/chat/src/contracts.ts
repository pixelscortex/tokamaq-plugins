import { contract, type Id } from "@tokamaq/sdk";

/** What `threadDeletedServer` providers get: the thread being deleted. */
export interface DeletedServerThread {
  readonly threadId: string;
}

export interface ThreadDeletedServer {
  /** Distinguishes multiple cleanup providers from the same plugin. */
  readonly id?: string;
  after(thread: DeletedServerThread): Promise<void>;
}

/** What `threadDeletedLocal` providers get, on the client that deleted the thread. */
export interface DeletedThread {
  readonly threadId: Id<"threads">;
  /** The stored path, if this thread had a folder. */
  readonly folder?: string;
  readonly folderOrigin?: string;
}

export interface ThreadDeletedLocal {
  /** Distinguishes multiple cleanup providers from the same plugin. */
  readonly id?: string;
  after(thread: DeletedThread): Promise<void | string>;
}

/** Deletes related server data in the same mutation as the thread. */
export const threadDeletedServer = contract<ThreadDeletedServer>("threadDeletedServer");

/** Runs on the client that deleted a thread, once the server has accepted the delete. */
export const threadDeletedLocal = contract<ThreadDeletedLocal>("threadDeletedLocal", {
  on: "caller",
  dataMethods: true,
});

/** Which member's folder is asked for: the thread, the member and the device they are on. */
export interface MemberFolderRequest {
  readonly threadId: string;
  readonly userId: string;
  readonly deviceId: string;
}

export interface MemberFolders {
  /** The member's folder for this thread on this device, an absolute path; null when this provider has none. */
  folderFor(request: MemberFolderRequest): Promise<string | null>;
}

/**
 * Supplies the folder of a member who did not start the thread, on one device.
 * Providers are server queries (`internalQuery`). The creator's folder stays chat's;
 * the first provider that answers with a path wins.
 */
export const memberFolders = contract<MemberFolders>("memberFolders");
