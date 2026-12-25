// Decides whether a labeled submission starts a hunt draft.
//
// The issue forms label themselves, so the label alone says nothing about who
// asked. A draft starts when a maintainer added the label (any label: only
// people with triage access can), or when a member opened the issue. Anyone
// else's submission waits for a maintainer to add `run-draft`.

const RUN_LABEL = 'run-draft';
const TRUSTED_ROLES = ['admin', 'maintain', 'write', 'triage'];
const TRUSTED_AUTHORS = ['OWNER', 'MEMBER', 'COLLABORATOR'];

module.exports = async ({ github, context, core }) => {
  const { issue, label, sender } = context.payload;
  const target = { ...context.repo, issue_number: issue.number };

  let trusted =
    sender.login === issue.user.login && TRUSTED_AUTHORS.includes(issue.author_association);
  if (!trusted) {
    try {
      const { data } = await github.rest.repos.getCollaboratorPermissionLevel({
        ...context.repo,
        username: sender.login,
      });
      trusted =
        TRUSTED_ROLES.includes(data.role_name) || ['admin', 'write'].includes(data.permission);
    } catch (error) {
      if (error.status !== 404) throw error;
    }
  }

  if (trusted) {
    // Take the label off again, so adding it another time starts another run.
    if (label.name === RUN_LABEL) {
      await github.rest.issues.removeLabel({ ...target, name: RUN_LABEL }).catch((error) => {
        if (error.status !== 404) throw error;
      });
    }
    core.setOutput('run', 'true');
    return;
  }

  // The label has to exist before a maintainer can pick it.
  await github.rest.issues
    .createLabel({
      ...context.repo,
      name: RUN_LABEL,
      color: '0E8A16',
      description: 'Maintainers: start the AI draft for this submission',
    })
    .catch((error) => {
      if (error.status !== 422) throw error; // 422: it already exists
    });
  await github.rest.issues.createComment({
    ...target,
    body:
      '👋 Thanks for your submission! A maintainer will take a look and start the draft.\n\n' +
      `**Maintainers:** add the \`${RUN_LABEL}\` label to draft a hunt from this issue.`,
  });
  core.setOutput('run', 'false');
};
