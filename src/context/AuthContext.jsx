import { createContext, useContext, useEffect, useState } from 'react';
import { useMsal, useIsAuthenticated } from '@azure/msal-react';
import { vmm } from '../api/vmm';

const AuthContext = createContext(null);

// Hardcoded superadmins only — everyone else is looked up in vmm_users table.
const HARDCODED_USERS = {
  'inder@openmind.in':    'superadmin',
  'amandeep@openmind.in': 'admin',
  'intern@openmind.in':   'admin',
  'kajal@openmind.in':    'admin',
};

export function AuthProvider({ children }) {
  const { accounts } = useMsal();
  const isAuthenticated = useIsAuthenticated();
  const [currentUser, setCurrentUser] = useState(null);
  const [roleLoading, setRoleLoading] = useState(false);

  useEffect(() => {
    if (!isAuthenticated || !accounts[0]) {
      setCurrentUser(null);
      return;
    }
    const msEmail = accounts[0].username;
    const msName  = accounts[0].name || msEmail;

    // Hardcoded users get in immediately without a DB lookup
    const hardcodedType = HARDCODED_USERS[msEmail.toLowerCase()];
    if (hardcodedType) {
      setCurrentUser({ id: 0, name: msName, email: msEmail, role: 'admin', type: hardcodedType });
      return;
    }

    setRoleLoading(true);
    vmm.getUserRole(msEmail)
      .then(res => {
        // The live n8n workflow returns { found: true, user }, while the demo
        // SQL middleware returns { success: true, user, role }. Accept either.
        const user = res?.user;
        const found = res?.found === true || (!!user && res?.success !== false);
        if (found && user) {
          setCurrentUser({
            id:    res.user.id,
            name:  res.user.name || msName,
            email: msEmail,
            role:  user.role || res.role || 'agent',
            type:  user.type || res.role || 'agent',
          });
        } else {
          setCurrentUser(null);
        }
      })
      .catch(() => setCurrentUser(null))
      .finally(() => setRoleLoading(false));
  }, [isAuthenticated, accounts]);

  return (
    <AuthContext.Provider value={{ currentUser, roleLoading, setCurrentUser }}>
      {children}
    </AuthContext.Provider>
  );
}

export const useAuth = () => useContext(AuthContext);
