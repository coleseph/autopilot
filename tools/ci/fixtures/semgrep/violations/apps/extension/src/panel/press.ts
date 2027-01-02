declare const button: HTMLButtonElement;
declare const tab: { send(msg: object): void };
button.click();
tab.send({ type: 'send.click' });
