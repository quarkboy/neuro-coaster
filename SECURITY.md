# Security policy

Security fixes target the current `master` branch.

## Reporting privately

Use [GitHub private vulnerability reporting](https://github.com/quarkboy/neuro-coaster/security/advisories/new) when available. If the form is unavailable, contact the maintainer privately at the contributor email listed by `git show -s --format=%ae cef5456`. Keep potential vulnerabilities out of public issues, pull requests and discussions.

Include the affected commit, platform, minimal reproduction, expected result and impact. Redact credentials, private URLs and personal data. Never attach game assets or profile databases. If a credential was exposed, revoke or rotate it promptly.

## Operating safely

Keep the console and game IPC on loopback. Anyone with console access can control the game. For remote use, set a strong random `CONSOLE_TOKEN` in the ignored `.env`, restrict network access, and use a trusted VPN or TLS proxy that preserves the Host and Origin headers. The built-in HTTP server does not encrypt traffic. Protect OBS query tokens from browser history, logs and screenshots. Restart the console after changing its token.

The setup page can browse local folders and start games. Keep its temporary loopback URL private. It closes when the Stream Console takes over. Keep profile/launcher.json private and never put API keys in SDK addresses.

Keep Gary profiles and seed databases private. Run contributions from untrusted sources in an isolated environment without personal credentials or game profiles.
