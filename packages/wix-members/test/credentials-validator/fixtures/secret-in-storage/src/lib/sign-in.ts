// The stored values are the password arguments of login() and register(), whatever the key.
export async function signIn(members: any, email: string, secretPhrase: string) {
    await members.login(email, secretPhrase);
    localStorage.setItem('lastLogin', secretPhrase);
}

export async function signUp(members: any, email: string, chosen: string) {
    await members.register(email, chosen);
    sessionStorage.setItem('userPassword', chosen);
}
