import type { OwnerRecord, OwnerRole } from '@trackify/domain/owner';
import type { OwnerAdminArguments } from './arguments';

export interface OwnerAdminDeps {
  /** AdminCreateUser with an emailed invite; returns the new user's `sub`. */
  createUser(email: string): Promise<string>;
  addToGroup(email: string, group: OwnerRole): Promise<void>;
  /** Undoes createUser when a later step fails. */
  deleteUser(email: string): Promise<void>;
  /** False when a record for this subject already exists (nothing is overwritten). */
  putOwner(owner: OwnerRecord, options: { onlyIfNew: true }): Promise<boolean>;
  print(line: string): void;
  now(): number;
}

export const toolActor = 'tool:owner-admin';

/** Returns the process exit code. */
export async function run(args: OwnerAdminArguments, deps: OwnerAdminDeps): Promise<number> {
  deps.print(`Owner ${args.email} as ${args.role} (${args.profile}, ${args.region})`);
  deps.print(`  1. Cognito: create the user in ${args.userPoolId} and email an invite`);
  deps.print(`  2. Cognito: add the user to group ${args.role}`);
  deps.print(`  3. DynamoDB: save PLATFORM / OWNER#<sub> in ${args.coreTable} (only if new)`);
  if (!args.apply) {
    deps.print('Dry run: nothing changed. Add --apply to create.');
    return 0;
  }

  let subject: string;
  try {
    subject = await deps.createUser(args.email);
  } catch (error) {
    // Most often the address already exists in the pool: that user is left exactly as it was.
    deps.print(`Could not create the Cognito user: ${message(error)}`);
    deps.print('No group or owner record was changed.');
    return 1;
  }
  deps.print(`Created Cognito user ${subject}; the invite email is on its way.`);

  // From here a failure would leave a Cognito user who can sign in but is refused by the owner
  // API. Remove that user, so running the tool again starts from a clean state.
  const undo = async (reason: string) => {
    deps.print(`${reason} Removing the Cognito user so nothing is left half-created...`);
    try {
      await deps.deleteUser(args.email);
      deps.print('Removed. Nothing changed; fix the problem and run the tool again.');
    } catch (error) {
      deps.print(`Could not remove it: ${message(error)}`);
      deps.print(
        `Remove it by hand: aws cognito-idp admin-delete-user --user-pool-id ${args.userPoolId} ` +
          `--username ${args.email} --profile ${args.profile} --region ${args.region}`,
      );
    }
    return 1;
  };

  try {
    await deps.addToGroup(args.email, args.role);
  } catch (error) {
    return undo(`Could not add the user to ${args.role}: ${message(error)}.`);
  }

  const at = deps.now();
  let saved: boolean;
  try {
    saved = await deps.putOwner(
      {
        subject,
        email: args.email,
        role: args.role,
        status: 'active',
        createdAt: at,
        updatedAt: at,
        createdBy: toolActor,
      },
      { onlyIfNew: true },
    );
  } catch (error) {
    return undo(`Could not save the owner record: ${message(error)}.`);
  }
  if (!saved) return undo(`An owner record for ${subject} already exists; it was not changed.`);

  // TODO(#11): record this in the owner audit log once the store exists.
  deps.print(`Saved. ${args.email} is an active ${args.role}.`);
  deps.print('They sign in with the emailed temporary password, then set a password and MFA.');
  return 0;
}

function message(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
