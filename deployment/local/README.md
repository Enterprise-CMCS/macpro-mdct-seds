<!-- This file is managed by macpro-mdct-core so if you'd like to change it let's do it there -->

# Running Locally with MiniStack

The `./run local` command runs SEDS locally by deploying the stack into MiniStack under Colima. Cognito user pools, app clients, and seeded users are local MiniStack resources.

## Prerequisites

Before running the application locally, ensure the following dependencies are installed:

### Required Installations

1. **Colima** - MiniStack runs inside a Colima-managed container.

The run script starts Colima when needed and pulls the MiniStack container image.

Links for the curious:

- Colima - https://github.com/abiosoft/colima

2. **A populated `.env` file** - Use `./run update-env`, or reuse an existing `.env` if you already have one outside this worktree.

## Deploying and Running Locally

```sh
# in a new terminal window
./run local
```

If `4566` or `3000` are already in use on your machine, you can override the emulator and UI ports:

```sh
MINISTACK_PORT=4570 LOCAL_UI_PORT=3002 ./run local
```

The script verifies Colima and MiniStack, starts MiniStack when needed, bootstraps CDK, deploys the local prerequisite stack, deploys the main stack, starts `cdklocal watch`, and starts the UI.

## Monitoring MiniStack

The local runner names the container `seds-ministack-local` by default.

Useful commands:

```sh
docker --context colima ps
docker --context colima logs seds-ministack-local
curl http://127.0.0.1:${MINISTACK_PORT:-4566}/health
```

### StackPort (optional UI)

[StackPort](https://github.com/DaviReisVieira/stackport) is soft-forked under `~/Projects/macpro-mdct-tools/apps/stackport` for browsing Lambda, DynamoDB, S3, and CloudWatch Logs against MiniStack. That fork is local-only (no upstream PRs).

Requires [uv](https://github.com/astral-sh/uv) (`brew install uv`, or re-run `mdct-setup.sh`).

```sh
# Standalone (MiniStack must already be up)
./run stackport

# Or start it with local
MDCT_STACKPORT=1 ./run local
```

Open http://127.0.0.1:8080 (override with `STACKPORT_PORT`). Point StackPort at MiniStack via `MINISTACK_PORT` / `AWS_ENDPOINT_URL` as needed.

## Notes

- Internally, the local CDK stage is named `ministack`. That is why stack names and raw API Gateway paths include `ministack`.
- The generated UI env points at Vite's local MiniStack API proxy:
  `/restapis/<apiId>/ministack/_user_request_`
- API Lambdas verify local Cognito ID tokens against the MiniStack user pool's
  JWKS endpoint. A running MiniStack with its seeded Cognito user pool is
  required for local API authentication.
- Use `./run reset` to stop the MiniStack container and tear down Colima.
- Local login uses users from `services/ui-auth/libs/users.json`. The seeded password can be overridden with `LOCAL_COGNITO_PASSWORD`.
