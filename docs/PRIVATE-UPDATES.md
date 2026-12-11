# Updates with private development

ChurchKit's development repository can be private while customers continue to receive signed updates. The desktop updater reads public GitHub Releases without credentials. A release in a private repository is not publicly readable, so changing the existing repository to private without moving the update feed would stop those update checks.

## Recommended arrangement

| Location | Contents | Access |
| --- | --- | --- |
| Development repository | Working code, history, issues and build workflow | Private |
| Separate releases repository | Signed application updates, full download, source archives, notices and checksums | Public |
| GitHub Actions secrets | Publisher signing key and publishing credential | Build workflow only |

The public repository can contain only a README and release metadata in its Git history. It does not need the private development history. Every release still includes the appropriate corresponding-source archives as downloadable assets. GPL recipients can use, modify and redistribute that source under the licence; repository privacy does not remove those rights.

Public download assets can be obtained without purchasing. If downloads must be limited to purchasers, see the account-based alternative below.

## Configure the public destination

1. Create a public repository, for example `gussherman15-cmyk/churchkit-releases`, and initialise it with a README. Keep the current repository's visibility unchanged during migration.
2. Change `updater/config.json` in the development repository:

   ```json
   {
     "repository": "gussherman15-cmyk/churchkit-releases",
     "previousRepositories": ["gussherman15-cmyk/churchkitrepo"]
   }
   ```

   Retain all the other compatibility/signing fields in that file. These migration instructions reach customers inside the signed application payload. They are not accepted from an untrusted release description.
3. Set the development repository's Actions variable `CHURCHKIT_RELEASE_REPOSITORY` to the public destination.
4. Add an Actions secret `CHURCHKIT_RELEASE_TOKEN` that can publish to that destination. Use a GitHub App credential supplied by an appropriate token-generation step, or a narrowly scoped fine-grained personal access token with Contents write permission for the releases repository. The existing implementation consumes the secret as `GH_TOKEN`; a GitHub App installation token is short-lived and must be generated for each run if using that approach. The default workflow token alone cannot write to a different repository.
5. Keep `CHURCHKIT_UPDATE_SIGNING_KEY` in the private development repository's Actions secrets. The application contains only its public verification key. Never distribute either private credential in the app or a release asset.
6. Provide the corresponding source materials described in [CORRESPONDING-SOURCE.md](../CORRESPONDING-SOURCE.md), then run **Release ChurchKit**. The workflow builds from the exact private source commit and publishes to the configured public destination. The public release tag points to a commit in the releases repository; `release-manifest.json` separately records the source commit. No private Git history is pushed to the public repository.

The destination must be public and active, and must be the configured repository or an explicit `previousRepositories` entry. Both source and binary assets are verified before publication. The existing pinned-signature and rollback checks still apply.

## Move existing installations before changing visibility

Existing versions continue checking their saved old repository until they receive a transition update or the operator changes that setting.

1. Publish the new signed version to the new public releases repository first.
2. Publish that transition version to the old repository too while it is still public. The payload's default repository points at the new destination, and `previousRepositories` names the old one. To use the workflow for this second publication, temporarily set `CHURCHKIT_RELEASE_REPOSITORY` to the old repository, run the same committed version, then restore the variable to the new destination. The publisher explicitly permits this configured transition source. Use the corresponding source assets at both locations.
3. An installation receiving the signed update moves its old official source to the new repository on its next launch. Its automatic-check preference is preserved. A custom source or an explicitly disabled/empty source is left alone.
4. Allow customers time to install the transition before making development private. A computer that missed the transition can still open **Settings → Updates**, enter the new public repository and choose **Check for updates**, or import the signed `.churchkit-update` file manually. The app itself continues working if the old feed becomes unavailable.

The source repository has not been made private and no destination has been created automatically by this code change. The shipped default stays `gussherman15-cmyk/churchkitrepo` until the actual new destination is configured.

## If only paying customers should download

A customer account can control downloads without product keys: purchase creates an account entitlement, the app signs in to an update service, and that service supplies a short-lived download link. Store builds in private object storage or retrieve them through a server-side GitHub integration. GitHub credentials stay on the server. Continue verifying ChurchKit's independent publisher signature after download.

That account service and authenticated transport are not implemented in this change. They require a chosen checkout/account provider and hosting. Customers must still receive the source and permissions required by the GPL; access-controlled initial delivery does not prohibit lawful redistribution afterward.

## References

- [GitHub release access](https://docs.github.com/en/repositories/releasing-projects-on-github/about-releases)
- [GitHub workflow authentication and cross-repository scope](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/about-authentication-to-github)
- [GitHub App tokens in workflows](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/making-authenticated-api-requests-with-a-github-app-in-a-github-actions-workflow)
- [GPLv3 distribution requirements](https://www.gnu.org/licenses/gpl-3.0.html)
