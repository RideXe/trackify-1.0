import {
  AdminAddUserToGroupCommand,
  AdminCreateUserCommand,
  AdminDeleteUserCommand,
  CognitoIdentityProviderClient,
} from '@aws-sdk/client-cognito-identity-provider';
import { createDocumentClient, DynamoOwnerStore } from '@trackify/data';
import { parseArguments } from './arguments';
import { run } from './run';

const args = parseArguments(process.argv.slice(2));
// Always an explicit profile and region: several AWS accounts live on one machine.
process.env.AWS_PROFILE = args.profile;
process.env.AWS_REGION = args.region;

const cognito = new CognitoIdentityProviderClient({});
const owners = new DynamoOwnerStore(createDocumentClient(), args.coreTable);

process.exitCode = await run(args, {
  async createUser(email) {
    const result = await cognito.send(
      new AdminCreateUserCommand({
        UserPoolId: args.userPoolId,
        Username: email,
        UserAttributes: [
          { Name: 'email', Value: email },
          { Name: 'email_verified', Value: 'true' },
        ],
        DesiredDeliveryMediums: ['EMAIL'],
      }),
    );
    const subject = result.User?.Attributes?.find((attribute) => attribute.Name === 'sub')?.Value;
    if (!subject) throw new Error('Cognito did not return the new user subject');
    return subject;
  },
  async addToGroup(email, group) {
    await cognito.send(
      new AdminAddUserToGroupCommand({
        UserPoolId: args.userPoolId,
        Username: email,
        GroupName: group,
      }),
    );
  },
  async deleteUser(email) {
    await cognito.send(
      new AdminDeleteUserCommand({ UserPoolId: args.userPoolId, Username: email }),
    );
  },
  putOwner: (owner, options) => owners.put(owner, options),
  print: (line) => console.info(line),
  now: () => Date.now(),
});
