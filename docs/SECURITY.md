# Reporting a security problem

**To the owner of this copy: put a real address where the brackets are before you publish it or sell from it.**

If you find a way to see, change or stop something you should not be able to, please tell us privately first.

- Write to **[SECURITY CONTACT EMAIL: not set yet]**. Do not open a public issue.
- Say what you did, what happened, which version (`HMS_VERSION`, or the commit) and how we can reach you.
- Use made-up data only. If you come across a real patient's information, stop, tell us, and keep no copy.
- Please do not test on a hospital's running system. Install a copy (`README.md`) and use the demonstration hospital.

What we aim to do: answer within **[NUMBER] working days**, tell you what we found, and say when a corrected version is out. We name people who report, if they wish. There is no reward scheme.

## If you run a hospital on this software

A problem with patients' data is an incident for you, not only a report to us.

1. Stop it getting worse: pause the person's access (Settings, Team), or take the server off the internet. Do not delete anything and do not reinstall.
2. Write down when you noticed it. **CERT-In asks to be told within 6 hours of that moment**, and the data protection rules add duties of their own (`docs/COMPLIANCE.md`).
3. Keep the evidence: operator console, System logs; Audit trail; `docker compose logs`; the backups.
4. Tell whoever runs the software for you, and your lawyer.

## Which versions get corrections

The newest one. Updating is described in `docs/DEPLOYMENT.md`.

## What to look at first

`docs/COMPLIANCE.md` lists the protections and their tests. `pnpm db:check` checks the separation of hospitals on a real database. `node scripts/audit.mjs` lists known weaknesses in the packages that are shipped.
