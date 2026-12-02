import { createContext, useState, useEffect, useCallback } from "react";
import { getMe } from "./services/auth.api";


export const AuthContext = createContext()


export const AuthProvider = ({ children }) => {

    const [user, setUser] = useState(null)
    const [entitlements, setEntitlements] = useState(null)
    const [loading, setLoading] = useState(true)

    const refreshUser = useCallback(async () => {
        try {
            const data = await getMe()
            if (data && data.user) {
                setUser(data.user)
                setEntitlements(data.entitlements || null)
                return data.user
            }
            setUser(null)
            setEntitlements(null)
            return null
        } catch {
            setUser(null)
            setEntitlements(null)
            return null
        }
    }, [])

    useEffect(() => {
        const fetchUser = async () => {
            await refreshUser()
            setLoading(false)
        }
        fetchUser()
    }, [refreshUser])


    return (
        <AuthContext.Provider value={{ user, setUser, entitlements, setEntitlements, loading, setLoading, refreshUser }} >
            {children}
        </AuthContext.Provider>
    )


}
