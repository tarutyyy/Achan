/** 1日1回動かすためのsystemdの設定。電源が切れていた日は、次に起動したときに動く。 */
export function units(options: { node: string; script: string; claudeDir: string; envFile: string }) {
  const quote = (value: string) => `"${value.replaceAll("%", "%%")}"`;
  return {
    "agent-chan-curator.service": `[Unit]
Description=agent-chan curator

[Service]
Type=oneshot
ExecStart=${quote(options.node)} ${quote(options.script)}
Environment=${quote(`PATH=${options.claudeDir}:/usr/local/bin:/usr/bin:/bin`)}
EnvironmentFile=-${options.envFile.replaceAll("%", "%%")}
TimeoutStartSec=2h
`,
    "agent-chan-curator.timer": `[Unit]
Description=Run agent-chan curator once a day

[Timer]
OnCalendar=*-*-* 04:30:00 Asia/Tokyo
RandomizedDelaySec=15min
Persistent=true

[Install]
WantedBy=timers.target
`,
  };
}
