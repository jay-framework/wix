import type { WixMembersContext } from '@jay-framework/wix-members';

// The stored values are the password arguments of login() and register(), whatever the key.
export async function signIn(members: WixMembersContext, email: string, secretPhrase: string) {
    await members.login(email, secretPhrase);
    localStorage.setItem('lastLogin', secretPhrase);
}

export async function signUp(members: WixMembersContext, email: string, chosen: string) {
    await members.register(email, chosen);
    sessionStorage.setItem('userPassword', chosen);
}
