// Picks the reviewer feedback for a regeneration: the newest comment a person
// wrote, if they opened the issue or are an admin or maintainer. Empty if none.

// Until PR #520 the workflows commented through HEARTH_TOKEN, so the comments
// on older issues look like that maintainer's own. These are their openings.
// Only the start of a comment counts, so a reviewer can still quote one.
const OLD_BOT_COMMENT = new RegExp(
  '^\\s*(?:' +
    [
      '✅ A new hunt has been drafted from your submission',
      '♻️ A new version of the hunt has been drafted!',
      '⚠️ \\*\\*Maximum Regeneration Limit Reached',
      '🚀 Your submission has been approved and a pull request has been created',
      '## 📋 Manual Content Required',
    ].join('|') +
    ')',
  'u',
);

const isBotComment = ({ user, body }) => user.type === 'Bot' || OLD_BOT_COMMENT.test(body);

module.exports = async ({ github, context, core }) => {
  const target = { ...context.repo, issue_number: context.issue.number };
  const { data: issue } = await github.rest.issues.get(target);
  const { data: comments } = await github.rest.issues.listComments(target);

  async function isAdminOrMaintainer(username) {
    try {
      const { data } = await github.rest.repos.getCollaboratorPermissionLevel({
        ...context.repo,
        username,
      });
      return ['admin', 'maintain'].includes(data.permission);
    } catch {
      return false;
    }
  }

  let feedback = '';
  for (const comment of comments.reverse()) {
    if (isBotComment(comment)) continue;
    const { login } = comment.user;
    if (login === issue.user.login || (await isAdminOrMaintainer(login))) {
      feedback = comment.body;
      break;
    }
  }
  core.setOutput('feedback', feedback);
};
