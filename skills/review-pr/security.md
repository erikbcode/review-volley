## Security

- No secrets, keys or tokens in code, tests or logs.
- Treat outside input as untrusted. Follow it to where it is used, such as a command, path, query or page, and check it or pass it so it cannot be read as code.
- Check who is allowed to perform every new action.
- Fail closed: a check that errors, or a setting that is missing, must not grant access.
- Add a dependency only when needed. Make sure it is the intended package, pin it as the project does and look at what installing it runs. Name it when you report your work.
- CI that runs on outsiders' code or text, including through an AI agent, must not give them secrets or write access.
