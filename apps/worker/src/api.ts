// The Lumcroft shelf service.
//
// Every request here belongs to one account, and that account is the only
// owner of every row it touches. The service never takes a user id from the
// caller: it comes from the signed session cookie, and Postgres enforces it
// with row level security.
//
// The work happens in Postgres, not in the Worker. A shelf is built by one
// query and replaced by one query, so a request stays well under the 10 ms of
// CPU that the free Worker plan allows.

import { handleAdmin } from "./admin.ts";
import { handleAdminApiKeys, handleApiKeys } from "./api-keys.ts";
import { handleAuthor, handleAuthorPublic } from "./author.ts";
import { isApiKeyRequest } from "./api-auth.ts";
import { handleAi } from "./ai.ts";
import { handleAbout, handleReaderTalk } from "./book-page.ts";
import type { AiEnv } from "./ai.ts";
import { AuthError, clearedCookie, handleAuth, sessionOwner } from "./auth.ts";
import type { AuthEnv, WaitUntil } from "./auth.ts";
import { asDbError } from "./db.ts";
import type { Db, Query } from "./db.ts";
import { handleContact, telegramConfigured } from "./contact.ts";
import type { ContactEnv } from "./contact.ts";
import { handleFileFetch } from "./file-fetch.ts";
import { corsHeaders } from "./http.ts";
import { mailReady } from "./mail.ts";
import { handleMcp, mcpCorsOrigins } from "./mcp.ts";
import { dispatchNotificationEmails, handleNotifications } from "./notifications.ts";
import { handlePublicApi } from "./public-api.ts";
import { handlePublisher, handleSharePublic, handleStorePublic } from "./publisher.ts";
import type { PublisherEnv } from "./publisher.ts";
import { handleAuthor as _unused } from "./author.ts";
