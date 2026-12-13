# Installing and managing extensions

Open **Settings → Extensions** on desktop or web. An extension can add a module, a connection,
actions inside Mail, commands in the palette or tools for agents. The same extension can provide
several of these. For example, Issue Lists can manage many projects in a single installation.

## Find an extension

- **Discover** lists extensions you can add here. **Installed** shows the ones you manage.
  **Updates** appears when a newer release is available. **Built in** groups the modules,
  features and agent types that ship with this app.
- Search by name, publisher or action. For example, type **read an event** to find Calendar.
  The first search looks across collections. Choose a collection to narrow the results.
  **Updates** can find a name or tool added in a new release. **Installed** searches the
  release you're using.
- Use **All types** to filter by what the extension adds. A single extension can appear
  under several filters. Press Enter to open a result and review its details.
  **All extensions** takes you back to your results. Escape clears a search.

## Organize the sidebar

When you have more than eight visible modules, the first seven stay in the sidebar.
**More modules** lists the rest and searches all visible modules by name or publisher.
The open module stays visible. To keep it on the sidebar, drag it above another module.
**Manage modules** lets you hide a workspace without turning off its extension.
For extensions you install, Otter remembers the order, visibility and last open workspace
on this computer or browser profile. Signing out clears those choices.

## Try Issue Lists

1. Sign in to your Otter account. In **Discover**, choose **Install** next to Issue Lists.
2. Review the publisher, source, version, account, supported platforms and data use. Allow
   **Keep its own lists on this device**. Leave the other permissions off for now.
3. Add a project, open **Issues** in the sidebar and add an item. Use another project to
   keep a separate list. You can search and edit the lists offline. These projects live on
   this device. They have no connection to Linear.
4. To create issues from mail, open Issue Lists under **Installed** and allow
   **Save the subject of a message you choose**. Open a message, choose **Create issue from
   email** and check the title and project. Nothing is added until you confirm.
5. Turn off the permission to remove that Mail action. Previously saved items stay in the list.

## Choose access

| Permission                                 | What it allows                                                                                                           |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| Keep its own lists on this device          | Save connections and items for this extension and your current account. Turning it off revokes all its access.           |
| Save the subject of a message you choose   | Copy the confirmed subject into the project you choose. The body, attachments and other messages stay out of the action. |
| Let agents see list names and search items | Agents can see project names and read matching items.                                                                    |
| Let agents see list names and add items    | Agents can see project names and request additions. Searching existing items requires the separate read permission.      |

Agent tools follow the chat's access mode. In a supervised chat, check the exact action and
destination before approving. You can allow one request, allow the action for that chat when
offered, or deny it. A full-access chat can make permitted changes without another prompt.
Giving access to an agent can share the names and results it uses with the agent's service.

## Keep, update or remove

- **Hide a module** in Settings → Modules to put away a workspace. Its connections, background
  work and permitted tools can still be active.
- **Turn off the extension** to stop its contributions and keep local items and permissions.
  Turn it back on to use them again. To restrict a single action, turn off its permission.
- **Review update** in Settings → Extensions when a new release is available. Additional
  permissions start off. Review them before accepting the change. You can restore a previous
  release if it still uses the current extension API and remains trusted. A withdrawn release
  cannot run.
- **Remove** deletes the extension's permissions, connections and local items. Check the item
  count before confirming. This cannot be undone. Turning it off preserves the data instead.
- **Unavailable installations** lists packages that this Otter build cannot load. Otter
  keeps their local items until you choose to remove them. Extensions must target the current
  API. Ask the author for a new build before removing data you still need.

Installs belong to this account **on this device**. The browser keeps them in its local profile.
Another device needs its own installation and grants. An expired session hides them until you
sign back in to the same account. Signing out, switching accounts or clearing this app's local
data removes the installation and its items. Keep a separate copy of anything you need to retain.

## Host support

| Capability                                                       | macOS     | Linux     | Web       | Otter Mail for iPhone | Otter Agents for iPhone                       |
| ---------------------------------------------------------------- | --------- | --------- | --------- | --------------------- | --------------------------------------------- |
| Bundled contributions                                            | Desktop   | Desktop   | Web       | Mail and Translation  | Agents, Drive and supported agent connections |
| Reviewed directory and local installs                            | Yes       | Yes       | Yes       | —                     | —                                             |
| Host-rendered workspaces, commands, Mail actions and agent tools | Yes       | Yes       | Yes       | —                     | —                                             |
| Development file import                                          | Dev build | Dev build | Dev build | —                     | —                                             |
| Administrator-provided private catalog file                      | Yes       | Yes       | —         | —                     | —                                             |
| Downloaded scripts, native code or custom React views            | —         | —         | —         | —                     | —                                             |

The table describes support in the host. A release must also support your platform and have
access to the resource it uses. See the [feature list](features.md) for individual modules.

**Otter maintainers choose what ships in each iPhone app.** You decide which of those
services to connect and what to allow. Installing an extension on a computer or in a browser
doesn't add it to either phone.

OpenClaw and Hermes [companions](gateway-companions.md) are installed separately by the
person running each gateway. An agent can use permitted tools through the connected Otter
app. Installing an Otter extension leaves the gateway untouched. Chrome Web Store extensions
in Browser also have their own installation flow.

The initial directory includes reviewed releases that ship with Otter. An administrator can
supply an additional verified desktop catalog. Development builds support local JSON files for
testing. The [author guide](extension-authoring.md) covers packaging, review and distribution.
