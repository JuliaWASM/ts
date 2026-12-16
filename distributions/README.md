# Distribution catalogue

Each directory has the source recipe, generated descriptor and exact content-addressed pin. The image carriers, filesystem bytes and notices are staged and mirrored separately.

| Name | Mirror status |
| --- | --- |
| `julia-repl` | First release candidate, with Revise and Plots. The kit pins this distribution. |
| `pluto-welcome` | Not yet served from the mirror. |
| `pluto-plants` | Not yet served from the mirror. |

For both Pluto images, the site adapter needs to seed the depot, start the notebook server, connect HTTP and WebSocket traffic, and load the matching notebook frontend. Test that flow through this kit before enabling either pin. See the [R2 runbook](../docs/R2.md) for upload and rollback.
