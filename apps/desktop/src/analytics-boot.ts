// Boot analytics on every web page. The pages load this small module beside
// their own entry, so no page entry needs another line.

import { bootAnalytics } from "./analytics";

bootAnalytics();
