const pantheon=['Selene','Athena','Zelda','Hephaestus'] as const;
export type ComposerRecipient=typeof pantheon[number];

export function composerPrompt(recipients:readonly ComposerRecipient[]){
 // This only formats preselected names. It cannot select participants or open a conversation.
 const unique=[...new Set(recipients)];
 const addressee=pantheon.every(name=>unique.includes(name))?'the Pantheon':
  new Intl.ListFormat('en-US',{type:'conjunction'}).format(unique);
 const label=addressee?'Message '+addressee:'Message';
 return {label,placeholder:label+'...'};
}
