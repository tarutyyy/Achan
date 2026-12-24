declare namespace Cloudflare {
  interface Env {
    DB: D1Database;
    /** 例: example.cloudflareaccess.com */
    ACCESS_TEAM_DOMAIN?: string;
    ACCESS_AUD?: string;
    OWNER_EMAIL?: string;
    /** 手元で画面を開くためのもの。localhost以外では効かない */
    DEV_ALLOW_ADMIN?: string;
  }
}
