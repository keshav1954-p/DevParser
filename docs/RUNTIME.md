# Runtime validation: threat model and approval proposal (6.11)

**Decision: disabled.** There is no execution endpoint. The backend image and its static-analysis subprocesses are not a sandbox for running submitted code. Static tests and image smoke tests feed synthetic text to analyzers; they do not run the text.

## Assets and threats

Protect other tenants' source, sessions, API keys, the host, internal networks, database, build infrastructure and availability. Assume hostile repositories, dependency metadata, test files, links, archives, compiler settings, generated patches and output. A trusted user can unknowingly upload malicious material.

| Threat | Proposed control | Evidence required before enabling |
|---|---|---|
| Host escape or cross-tenant reads | A fresh, hardware-isolated microVM per run on a separate worker fleet. No host mounts, privileged devices, container socket or shared writable volumes. | Independent boundary review and cross-job isolation tests. |
| Credential theft or exfiltration | No secrets in the guest, no cloud identity or metadata service, no DNS, no network interface. Broker copies only authorized snapshot bytes. | Denied egress and metadata checks, credential inventory and log review. |
| Resource exhaustion | Hypervisor CPU, memory and wall-clock limits; guest process, disk, inode and output quotas; account concurrency caps. | Controlled limit tests and independent watchdog teardown, including cancellation and worker loss. |
| Supply-chain and startup hooks | Signed, pinned, read-only language images. Explicit allowlisted tools and tests only. No package downloads, project installation, startup hooks or submitted build configurations. | Reproducible image audit and clean environment tests. |
| Forged results, persistence or data leakage | Bind request to user, immutable snapshot digest, candidate digest and test manifest. Treat bounded stdout and artifacts as untrusted text, never commands or HTML. Destroy scratch storage and guest after every outcome. | Ownership, replay, output truncation, cleanup and failure-injection tests. |

## Proposed workflow, not implemented

1. Request explicit approval for the isolation design and cost before provisioning anything. Reassess guest kernel, hypervisor and network policy with a security reviewer.
2. Use a separate broker. Verify ownership before admission, limit jobs and issue a one-time, narrow work ticket to the trusted supervisor, not the guest. Never send user JWTs, provider credentials or unrestricted database access to workers.
3. Start with synthetic fixtures only. Initial proposed ceilings: one CPU, 512 MiB RAM, 32 processes, 32 MiB scratch, 10 seconds and 64 KiB combined output. Measure startup separately. Fail closed when isolation or cleanup cannot be verified.
4. Run original and candidate in different disposable environments with identical trusted fixture inputs. Report timeouts, failures, skipped tests and observed differences independently. Passing tests show only tested behavior, not equivalence.
5. Require a second review of isolation evidence, abuse costs, incident response and retention before any user submissions. Provide an immediate kill switch and leave static validation independent.

Residual risks include hypervisor and parser defects, hardware side channels, incomplete tests, nondeterminism, sensitive output and capacity exhaustion. A conventional Docker container alone does not meet this boundary. No rollout is authorized by this document.
