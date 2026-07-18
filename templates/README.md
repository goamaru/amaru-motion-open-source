# Agreement templates

Agreement `.docx` files are intentionally not distributed with the public
source because they may contain organization-specific legal and contact
information.

To enable agreement generation, provide your own templates in this directory:

- `coaching-agreement-template.docx`
- `recruiting-agreement.docx`
- `aifsg-agreement.docx`

Review `src/app/api/clients/[id]/agreement/route.ts` for the supported template
variables.
