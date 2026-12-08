# Account Vault and project .env

Save credentials by name so an agent can pass them to a command as environment variables. Use **Settings → Account → Vault** for credentials you use across projects. Use a project's **.env** for credentials specific to that project.

## Get started

1. Open **Vault** in account settings or use the project's **.env** control in a thread.
2. Enter a name such as `kaggle` and save the value.
3. Ask the agent to run the command with the secret named `kaggle`.

The agent lists the names with `vault_list`, then runs the command with `vault_run`, naming the environment variable that should hold the secret (`KAGGLE_KEY` for `kaggle`). Names start with a letter and can contain letters, digits, `-`, and `_`. A project .env entry takes precedence over an account entry with the same name.

You can replace a value, rename a secret, or delete it from the same dialog. Values are write-only: once saved they are never shown again, by the dialog or to an agent. Replace one to change it.

## What the agent sees

The command's output comes back with every occurrence of the value replaced by `[redacted:name]`, including a value that arrives in pieces. The thread records the command and the secret names it used, never the values. If the agent names a secret you did not save, it gets an error that lists the names that exist.

`vault_run` runs in the thread's folder, or a folder inside it, with PowerShell on Windows and `sh` elsewhere. It needs a thread in **Full access**, because no approval prompt shows you the command first. In other permission modes the agent is told to ask you to switch.

## Limits

Redaction stops a secret from showing up by accident in chat or logs. It does not stop an agent that is allowed to run commands from copying the value on purpose, for example by writing it to a file or sending it over the network. Only save secrets you would trust that agent with, and prefer narrow, revocable keys.

Ocean encrypts the account Vault on the host and syncs only encrypted data. Your account passphrase unlocks it. Resetting a forgotten password erases the synced Vault. The project .env is encrypted in the host's data folder and stays there until you remove its entries. Restoring a deleted project restores access to its retained .env entries.

For a one-off secret the agent asks for itself, see [Secrets](./secrets.md).
