# Voter en ligne — mode d'emploi du Bureau

**Où :** Dashboard → Assemblées → l'assemblée → « Préparer et conduire l'assemblée » → onglet **« Tenir »** → cadre **« Votes »**. Côté membres : leur lien personnel habituel (`/assemblee#…`).

## 1. Choisir le mode à l'ouverture (admin)
| Mode | Quand l'utiliser |
|---|---|
| **Main levée** / **Bulletin secret papier** | Comme au lot 3 : le scrutateur saisit les totaux |
| **Électronique (public)** | Vote nominatif depuis les téléphones ; le Bureau voit qui a voté quoi |
| **Électronique secret** | Vote secret depuis les téléphones ; personne ne voit les choix |

Une résolution prévue « secrète » ne peut se voter qu'en secret (papier ou électronique secret).

**Important :** la liste des voix est **figée à l'ouverture**. Un membre pointé après l'ouverture ne vote pas sur cette résolution, mais il votera sur les suivantes. Pointez donc tout le monde **avant** d'ouvrir le vote.

## 2. Ce que fait le membre
1. Il doit être **pointé présent** par le secrétaire (sur place, ou à l'appel en visio).
2. Sur sa page, le bloc **« Vote en séance »** apparaît tout seul : texte exact de la résolution, puis **Pour / Contre / Abstention**.
3. Il vote **une fois pour sa voix**, puis **une fois pour chaque procuration** qu'il porte.
4. Il confirme : c'est **définitif**. Un second envoi répond « déjà voté ».

## 3. Membre sans téléphone (scrutateur)
Ouvrir **« Vote assisté »** sous le vote, chercher le nom :
- **Vote public :** cliquer le choix que le membre exprime devant vous.
- **Vote secret :** lui remettre un **bulletin papier**, puis cliquer **« A voté sur papier »**. Son choix n'est jamais saisi.
- Après le dépouillement de l'urne papier : **« Enregistrer les totaux papier »**. Leur somme doit égaler le nombre de voix notées « papier ».

## 4. Suivre et proclamer (admin)
- Pendant le vote : **« 31 voix exprimées sur 47 »**, aussi sur la vue à projeter. En vote public, le décompte en direct ; en **secret, aucun décompte pour personne** avant la fermeture.
- **« Fermer l'urne et proclamer »** : plus aucun vote n'est accepté, puis la base calcule le résultat.
- Égalité : la base demande la **voix prépondérante** du Président (l'urne reste fermée en attendant).
- Problème (lien volé, erreur) : **« Annuler ce vote »** avec un motif, puis revoter. Les bulletins secrets non comptés sont effacés.

## 5. Le secret du vote, en clair
- Depuis le site, **personne, admin compris, ne peut relier un bulletin à un membre**. Seuls les totaux sortent, et après le dépouillement les bulletins sont effacés.
- Limites : une personne ayant les accès techniques de Supabase pourrait, avec des moyens poussés, tenter un rapprochement pendant le vote. Si très peu de personnes votent, ou toutes pareil, le résultat révèle les choix (comme sur papier). Un mandataire sait ce qu'il a voté pour ses mandants.
- Un membre qui voit « déjà voté » sans avoir voté doit **prévenir le Bureau immédiatement**.

## 6. Plan de secours
Si le réseau tombe : **annuler le vote électronique** et revoter **à main levée ou sur papier**. Toute la séance peut se tenir sur papier.
