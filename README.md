# TracePass DPP Registry tool

Registers your battery passports from [TracePass](https://tracepass.eu) in the EU Digital
Product Passport Registry, with your own Registry key. The key is created on your computer and
never leaves it.

- You approve passports in TracePass. The tool takes those, registers them, and records the
  Registry's answer on each passport.
- It works only with your own passports in TracePass. There is no way to type an address or load
  a file.
- It talks to TracePass and to the EU Registry, and to nobody else.
- The registration is made by your own Registry account. You remain the responsible economic
  operator.

> **Status.** The Registry's test environment is open. Its production environment does not offer
> service accounts yet, so the tool can only make test registrations today. A test registration
> has no legal effect.

## What you need

- A paid TracePass plan and an administrator account there.
- Your organisation in the EU DPP Registry. To register passports it must be **verified**.
- [Node.js](https://nodejs.org) 22 or newer, or Docker.

## Set it up

```sh
npm install --global @tracepass/dpp-registry-tool
tracepass-dpp-registry-tool init
```

On Windows use the Command Prompt: PowerShell may refuse to start commands installed with npm.

`init` takes you through these steps. You can stop at any point and run it again later.

1. **TracePass API key.** In TracePass open _Developer_, choose _Create Key_ and pick _Only
   automatic registration in the EU DPP Registry_. Such a key can do nothing else.
2. **Your Registry key.** Choose a passphrase. The tool creates the key pair and saves the
   private part encrypted.
3. **The Registry website.** Open _Organisation > Service Accounts > Add Service Account_:
   - _Alias_: any name.
   - _Roles_: Register DPPs, Read Activity Dashboard, Read DPP Registrations. They cannot be
     changed later.
   - _Public Key_: the `public-key-….pem` file the tool shows you.
   - _Key ID_: leave the proposed value. The tool shows the same one.
   - _Credential Expiration Date_: one year is proposed, two years is the most.
   - Choose _Generate Service Account_ and copy the _Client ID_.
4. **Client ID and expiry date.** Type both into the tool. It signs in once to try the key and
   registers nothing.
5. **Unattended runs.** Say whether the tool may save the API key and the passphrase in its
   folder.

`tracepass-dpp-registry-tool check` repeats the sign-in test at any time.

## Use it

In TracePass, select published battery passports in the list and choose _Approve for automatic
registration_, or open one and choose _Approve_ in its _EU DPP Registry_ panel. Then:

```sh
tracepass-dpp-registry-tool run               # one round
tracepass-dpp-registry-tool run --every 15m   # keeps going
```

**A registration cannot be deleted from the Registry**, not even a test one. Approve only what
you mean to register.

You can stop the tool at any moment. The next run continues the same submission, and the Registry
does not register a passport twice.

| Option                                     | Meaning                                                                                                     |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| `--environment acceptance` or `production` | Which Registry. The default is `acceptance`, the test one.                                                  |
| `--every 15m`                              | With `run`: repeat after this long, from `5m` to `24h`.                                                     |
| `--folder <path>`                          | Where the settings and the key are. The default is `.tracepass-registry/<environment>` in your home folder. |

The exit code is 0 when the round was completed, 1 when something needs attention, and 2 for a
mistake in the command. A passport that the Registry refused does not change the exit code: its
reason is on the passport in TracePass.

### On a server

Use `run --every`, or let the computer start `run` ([below](#start-it-every-15-minutes)). The two
secrets come from the first of these that is set:

|                          | TracePass API key        | Passphrase of the Registry key |
| ------------------------ | ------------------------ | ------------------------------ |
| Environment variable     | `TRACEPASS_API_KEY`      | `REGISTRY_KEY_PASSPHRASE`      |
| File named by a variable | `TRACEPASS_API_KEY_FILE` | `REGISTRY_KEY_PASSPHRASE_FILE` |
| File saved by `init`     | in the tool's folder     | in the tool's folder           |

Do not write either secret into the command itself: other users of the computer can see it.

Behind a company proxy, set `HTTPS_PROXY` and `NODE_USE_ENV_PROXY=1` (Node.js 24 or newer).

### Start it every 15 minutes

Let `init` save both secrets first. Then paste the command for your system once; pasting it again
replaces the schedule. What the tool prints goes to `dpp-registry-tool.log` in your home folder.

macOS and Linux:

```sh
(crontab -l 2>/dev/null | grep -v 'tracepass-dpp-registry-tool run >>'; echo "*/15 * * * * PATH='$PATH' tracepass-dpp-registry-tool run >> '$HOME/dpp-registry-tool.log' 2>&1") | crontab -
```

Windows, in PowerShell (it runs while you are signed in):

```powershell
Register-ScheduledTask -Force -TaskName "TracePass registration" -Action (New-ScheduledTaskAction -Execute cmd.exe -Argument '/c tracepass-dpp-registry-tool run >> "%USERPROFILE%\dpp-registry-tool.log" 2>&1') -Trigger (New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes 15)) -Settings (New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable)
```

To stop it, on macOS and Linux:

```sh
crontab -l | grep -v 'tracepass-dpp-registry-tool run >>' | crontab -
```

On Windows:

```powershell
Unregister-ScheduledTask -Confirm:$false -TaskName "TracePass registration"
```

### With Docker

```sh
mkdir -p registry-tool
docker run -it --rm --user "$(id -u):$(id -g)" -v "$PWD/registry-tool:/data" \
  ghcr.io/malinoto/tracepass-dpp-registry-tool init
docker run -d --restart on-failure --user "$(id -u):$(id -g)" -v "$PWD/registry-tool:/data" \
  ghcr.io/malinoto/tracepass-dpp-registry-tool run --every 15m
```

The settings, the encrypted key and the public key file are then in `registry-tool` on your
computer.

## Replace the key

The tool warns you from 60 days before the key expires.

```sh
tracepass-dpp-registry-tool new-key
```

It creates a second key, shows where to add it (_Create Credential_ on your service account),
tries it, and only then starts using it. Afterwards revoke the old key on the Registry website.

**If the key may have leaked:** on the Registry website open the service account and choose
_Revoke_ at once. This stops the key immediately and cannot be undone. Then use `new-key`.

## When something goes wrong

| Message                                                | What to do                                                                                                                                                                                |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The Registry does not accept your key                  | Check the Client ID, that you uploaded this key's public file, and that the key is not expired or revoked.                                                                                |
| The Registry does not let this service account do this | Check that your organisation is verified and that the account has the three roles. Roles cannot be added later: create a new service account, then use `new-key` and enter its Client ID. |
| TracePass does not accept your API key                 | Create a new one on the _Developer_ page.                                                                                                                                                 |
| Left out: passport …                                   | TracePass found something the Registry would refuse. The reason follows.                                                                                                                  |
| The Registry is still deciding                         | Nothing. The next run continues.                                                                                                                                                          |

The help pages in TracePass explain every step with pictures:
[Set up the registration tool](https://app.tracepass.eu/help?guide=registry-tool-setup).

## What each side gets to see

|               | Private key | Passphrase | Registry sign-in | TracePass API key |
| ------------- | ----------- | ---------- | ---------------- | ----------------- |
| Your computer | yes         | yes        | yes              | yes               |
| EU Registry   | no          | no         | yes              | no                |
| TracePass     | no          | no         | no               | yes               |

TracePass receives the result of each submission, the tool's version and your key's expiry date,
so it can show them in your settings.

## Development

```sh
npm install
npm run check   # lint, format, types, tests, build
```

The tests run against stand-ins for both services and need no account. Security reports:
[SECURITY.md](./SECURITY.md).

Apache-2.0. TracePass is not affiliated with the European Commission.
