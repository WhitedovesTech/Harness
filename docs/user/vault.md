# Vault

Give an agent a credential by name, without pasting it into chat. Each project has its own vault of named secrets. An agent runs a command with a secret in its environment, and Ocean hides the value from everything the agent sees.

## Get started

The vault is in the web and desktop apps. The mobile app cannot manage it yet, but agents you start from your phone can still use secrets you saved elsewhere.

1. Open a thread in the project and choose the lock button in the chat header, or run **Open vault** from the command palette.
2. Choose **Add secret**, give it a name such as `kaggle`, and enter the value.
3. Tell the agent in chat: "Download the dataset with the Kaggle CLI. The key is in the vault as `kaggle`."

The agent lists the names with `vault_list`, then runs the command with `vault_run`, naming the environment variable that should hold the secret (`KAGGLE_KEY` for `kaggle`). Names are letters, digits, `-` and `_`, start with a letter, and are unique within a project. Another project's agents cannot use them.

You can replace a value, rename a secret, or delete it from the same dialog. Values are write-only: once saved they are never shown again, by the dialog or to an agent. Replace one to change it.

## What the agent sees

The command's output comes back with every occurrence of the value replaced by `[redacted:name]`, including a value that arrives in pieces. The thread records the command and the secret names it used, never the values. If the agent names a secret you did not save, it gets an error that lists the names that exist.

`vault_run` runs in the thread's folder, or a folder inside it, with PowerShell on Windows and `sh` elsewhere. It needs a thread in **Full access**, because no approval prompt shows you the command first. In other permission modes the agent is told to ask you to switch.

## Limits

Redaction stops a secret from showing up by accident in chat or logs. It does not stop an agent that is allowed to run commands from copying the value on purpose, for example by writing it to a file or sending it over the network. Only save secrets you would trust that agent with, and prefer narrow, revocable keys.

Values are encrypted on disk with a key stored next to them in Ocean's data folder. That protects a copied file or backup, not someone who can read the whole folder on the host. Changing the vault needs the same permission as changing server settings, so guests and limited sessions cannot open it.

For a one-off secret the agent asks for itself, see [Secrets](./secrets.md).
