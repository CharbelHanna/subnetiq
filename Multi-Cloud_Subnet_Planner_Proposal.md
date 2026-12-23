# Multi-Cloud Subnet Planner

Proposal for an interactive IPv4 subnet calculator and designer for Azure, AWS and Google Cloud

Prepared: 23 December 2026

Prepared for: Charbel Hanna

## 1. Purpose and recommendation

The goal is an interactive subnet calculator that goes beyond a traditional CIDR calculator. A user enters a CIDR range and immediately sees the total addresses and the usable hosts for a traditional network and for Azure, AWS and Google Cloud. The user can then divide the range into multiple subnets and see the resulting distribution.

Recommendation: build the first version with plain HTML, CSS and JavaScript, with no framework and no backend. It runs entirely in the browser, works offline, and can be deployed as a static site or shared as a single HTML file.

## 2. Recommended technology stack

| Technology | Purpose | Recommendation |
| --- | --- | --- |
| HTML5 | User interface and structure | Essential |
| CSS3 | Styling, responsive layout, light and dark themes | Essential |
| Vanilla JavaScript | CIDR maths, subnet division, validation, VLSM | Essential |
| SVG | Interactive subnet distribution visual | Recommended |
| Local Storage | Saving network designs in the browser | Optional |
| Tailwind CSS | Faster interface styling | Optional |
| React | Component-based UI for larger versions | Future expansion |
| Python / backend | Server-side APIs and shared storage | Not required initially |

### Why plain JavaScript

- **Simple deployment.** No server, database or build pipeline to maintain.
- **Fast.** IPv4 arithmetic is lightweight and runs instantly in the browser.
- **Interactive.** Results update as the user types or changes the cloud provider.
- **Offline.** Engineers can open the file locally with no internet connection.
- **Easy to extend.** Cloud rules live in a separate configuration layer, so they can be updated without changing the engine.

## 3. Multi-cloud calculation rules

The calculator applies the reserved-address rules of each provider automatically. Usable hosts equal total addresses minus reserved addresses.

| Network type | Reserved IPs per subnet | Usable in /24 | Usable in /26 | Usable in /28 |
| --- | ---: | ---: | ---: | ---: |
| Traditional IPv4 | 2 | 254 | 62 | 14 |
| Microsoft Azure | 5 | 251 | 59 | 11 |
| AWS | 5 | 251 | 59 | 11 |
| Google Cloud (primary range) | 4 | 252 | 60 | 12 |

*Note: these are the general-purpose rules for standard private IPv4 subnets. Special-purpose subnets (for example Azure Gateway or Bastion subnets, GCP secondary ranges or proxy-only subnets) need additional, service-specific rules. The reserved-address figures should be verified against the current official Azure, AWS and Google Cloud documentation before release.*

## 4. Core features

### A. Subnet calculator

- CIDR input validation and normalisation to the network boundary
- Network address, subnet mask, wildcard mask
- First and last usable IP addresses (cloud-specific)
- Total addresses, reserved addresses and usable hosts
- Side-by-side comparison across Azure, AWS, GCP and traditional networks

### B. Interactive subnet division

This is the central feature of the application.

- Divide a range into 2, 4, 8, 16 or 32 equal subnets in one click
- Divide any individual subnet again, recursively, using a Divide button on each row
- Merge correctly aligned sibling subnets back together
- Undo and redo operations
- Proportional visual bar showing each subnet's share of the address space
- Live totals: usable IPs, reserved IPs and the extra overhead caused by splitting
- Warnings when a subnet falls outside the provider's supported size limits

### C. Intelligent distribution (VLSM)

The user lists the subnets required with the number of usable hosts, and the calculator recommends the allocation using Variable Length Subnet Masking. Largest requirements are allocated first to minimise fragmentation. Example for a parent range of 10.0.0.0/24 on Azure:

| Subnet name | Required usable IPs | Recommended CIDR | Usable IPs | Reserved |
| --- | ---: | --- | ---: | ---: |
| Application | 100 | 10.0.0.0/25 | 123 | 5 |
| Backend | 50 | 10.0.0.128/26 | 59 | 5 |
| Management | 20 | 10.0.0.192/27 | 27 | 5 |
| Private endpoints | 10 | 10.0.0.224/28 | 11 | 5 |
| Unallocated | - | 10.0.0.240/28 | 11 | - |

## 5. Cloud-specific scenarios

Service-aware validation is what would differentiate this tool from existing subnet calculators.

| Cloud | Scenarios to support |
| --- | --- |
| Azure | Azure Bastion, VPN Gateway, Azure Firewall, Application Gateway, AKS, Container Apps, Private Endpoints |
| AWS | Public and private subnets, EKS, NAT Gateway, multi-Availability Zone distribution |
| GCP | GKE, primary and secondary IP ranges, proxy-only subnets, Private Service Access |
| Traditional | VLANs, management networks, point-to-point networks |

For each scenario the tool should show the minimum and recommended subnet size, mandatory subnet names where applicable, service-specific overhead, scaling headroom and deployment warnings. For example, an Application Gateway subnet should be sized from the selected SKU and expected scale, not only from the generic usable-IP count.

## 6. Advanced architecture planning

| Feature | Purpose |
| --- | --- |
| Hub-and-spoke designer | Allocate address ranges across hub and spoke networks |
| Landing Zone planner | Distribute address space across platform and application landing zones |
| Multi-region planner | Reserve non-overlapping CIDRs for several regions |
| Environment planner | Allocate ranges for production, development, test and UAT |
| IP overlap checker | Validate peering and connectivity designs |
| Growth reservation | Reserve address space for future expansion |
| IP utilisation view | Show consumed, reserved and unallocated capacity |
| Infrastructure as Code export | Generate Terraform, Bicep and JSON configurations |
| Export and import | Save and reload designs as JSON, CSV or Excel |

## 7. Application architecture

Keep calculation logic separate from the user interface, even for a simple static site.

| File | Responsibility |
| --- | --- |
| index.html | Main user interface |
| styles.css | Responsive design and themes |
| app.js | User interactions and application state |
| cidr-engine.js | IPv4 and CIDR mathematical operations |
| cloud-rules.js | Azure, AWS and GCP validation rules (configuration-driven) |
| subnet-engine.js | Division, merging and VLSM allocation |
| visualization.js | Interactive subnet distribution |
| export.js | Terraform, Bicep, JSON and CSV generation |

## 8. Implementation roadmap

| Phase | Deliverables | Estimated effort |
| --- | --- | --- |
| Phase 1 | CIDR calculator and multi-cloud comparison | 1-2 days |
| Phase 2 | Interactive splitting, merging and visualisation | 2-3 days |
| Phase 3 | Intelligent VLSM distribution | 2-3 days |
| Phase 4 | Cloud-specific service rules | 3-5 days |
| Phase 5 | Landing Zone planning and IaC exports | 3-5 days |
| Phase 6 | Testing, UI refinement and deployment | 2-3 days |

*Estimates are indicative, for one developer, and depend on the depth of the cloud-specific validation.*

## 9. Final recommendation

| Component | Recommended technology |
| --- | --- |
| Frontend | HTML5 |
| Styling | CSS3 |
| Calculation engine | Vanilla JavaScript |
| Visualisation | SVG and CSS |
| Cloud rules | JSON configuration |
| Persistence | Browser Local Storage |
| Unit testing | Vitest |
| Hosting | GitHub Pages or Azure Static Web Apps |
| Backend and authentication | None initially |

Avoid React, Angular or a backend in version 1. JavaScript is fully capable of IPv4 calculations, VLSM allocation, dynamic visualisation and Infrastructure as Code generation. The tool becomes a differentiated product by combining three capabilities: a Subnet Calculator for capacity, a Subnet Designer for interactive division and allocation, and a Cloud Network Architect for cloud-specific recommendations and validation.
